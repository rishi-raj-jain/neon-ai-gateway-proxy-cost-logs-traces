import type { Context, Hono } from 'hono';
import { authenticate } from '../caller';
import { pool } from '../db';
import { errorResponse } from '../errors';
import { costUsd, getPrice, syncPrices } from '../prices';
import { flushTraces, recordTrace, type Attempt } from '../tracing';
import type { Ctx, Policy } from '../types';
import { toUsage } from '../usage';

const TAGS_HEADER = 'x-proxy-tags';
const COST_HEADER = 'x-proxy-cost-usd';
const MAX_TAGS = 10;
const TAG = /^[a-z0-9_.-]{1,32}=[\w.:/@-]{1,64}$/i; // key=value
const RETENTION_DAYS = Number(process.env.LOG_RETENTION_DAYS || 30);

// This module's per-request data in ctx.state.
interface State {
  tags?: Record<string, string>;
  attempts: Attempt[];
}
const stateOf = (ctx: Ctx) => (ctx.state.observability ??= { attempts: [] }) as State;

// Tags from x-proxy-tags and the key's meta.tags. The key's tags win, so a caller can't relabel itself.
function tagsOf(ctx: Ctx): { tags: Record<string, string>; error?: string } {
  const state = stateOf(ctx);
  if (state.tags) return { tags: state.tags };
  const pairs = (ctx.req.headers.get(TAGS_HEADER) ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const valid = pairs.length <= MAX_TAGS && pairs.every((p) => TAG.test(p));
  const fromHeader = valid ? Object.fromEntries(pairs.map((p) => p.split('='))) : {};
  const tags = { ...fromHeader, ...((ctx.caller.meta.tags ?? {}) as Record<string, string>) };
  state.tags = tags;
  return valid
    ? { tags }
    : { tags, error: `${TAGS_HEADER} must be up to ${MAX_TAGS} comma-separated key=value pairs` };
}

// The error code in an error body from the gateway or the proxy, in any of the three shapes.
function errorCodeOf(body?: string): string | null {
  try {
    const { error_code, error = {} } = JSON.parse(body ?? '');
    return (
      error_code ??
      error.details?.[0]?.reason ??
      (typeof error.code === 'string' ? error.code : null) ??
      error.type ??
      // A Gemini error has a status, such as INVALID_ARGUMENT, and a numeric code.
      error.status ??
      (error.code == null ? null : String(error.code))
    );
  } catch {
    return null;
  }
}

// Errors from the routes below use the OpenAI shape.
const fail = (status: number, code: string, message: string) =>
  errorResponse(
    { requestId: crypto.randomUUID(), req: { format: 'openai' } },
    status,
    code,
    message
  );
// Neon strips X-Neon-* headers from every request except its own trigger calls.
const fromTrigger = (c: Context) => !!c.req.header('x-neon-trigger-invocation-id');

export const observability: Policy = {
  name: 'observability',

  routes(app: Hono) {
    // Schedule triggers call the next two routes.
    app.post('/_proxy/observability/sync-prices', async (c) => {
      if (!fromTrigger(c))
        return fail(401, 'not_a_trigger', 'Only a schedule trigger can call this route');
      return c.json({ models: await syncPrices(pool) });
    });
    app.post('/_proxy/observability/prune', async (c) => {
      if (!fromTrigger(c))
        return fail(401, 'not_a_trigger', 'Only a schedule trigger can call this route');
      let deleted = 0;
      for (let batch = 5000; batch === 5000; ) {
        // Small batches keep each DELETE short.
        const { rowCount } = await pool.query(
          `DELETE FROM proxy_requests WHERE request_id IN (SELECT request_id FROM proxy_requests
             WHERE created_at < now() - make_interval(days => $1) LIMIT 5000)`,
          [RETENTION_DAYS]
        );
        batch = rowCount ?? 0;
        deleted += batch;
      }
      return c.json({ deleted, retention_days: RETENTION_DAYS });
    });
    // A caller reads one of its own requests, for example to get the cost of a stream.
    app.get('/_proxy/observability/requests/:id', async (c) => {
      const caller = await authenticate(c).catch(() => null);
      if (!caller) return fail(401, 'invalid_api_key', 'Missing, invalid, or revoked proxy key');
      const { rows } = await pool.query(
        `SELECT request_id, created_at, model, status, latency_ms, ttft_ms, input_tokens, output_tokens,
                cache_read_tokens, cache_write_tokens, reasoning_tokens, cost_usd::float8, tags
         FROM proxy_requests WHERE request_id = $1 AND key_id = $2`,
        [c.req.param('id'), caller.keyId]
      );
      return rows[0]
        ? c.json(rows[0])
        : fail(404, 'not_found', 'No request with this ID for this key');
    });
  },

  async before(ctx) {
    const { error } = tagsOf(ctx);
    if (error) return errorResponse(ctx, 400, 'invalid_tags', error);
  },

  // Registered last, so each call is one upstream attempt, even when a policy before it retries.
  async forward(ctx, next) {
    const attempt: Attempt = {
      model: ctx.req.model ?? null,
      status: 0,
      startedAt: Date.now(),
      ms: 0,
    };
    stateOf(ctx).attempts.push(attempt);
    const res = await next(); // if this throws, the attempt keeps status 0
    Object.assign(attempt, { status: res.status, ms: Date.now() - attempt.startedAt });
    if (ctx.req.stream || !res.ok || !res.headers.get('content-type')?.includes('json')) return res;

    // A JSON response is complete before the caller gets it, so its cost can go in a header.
    const text = await res.text();
    const headers = new Headers(res.headers);
    try {
      const json = JSON.parse(text);
      const raw = json.usage ?? json.usageMetadata;
      const price = raw && ctx.req.model ? await getPrice(ctx.req.model) : null;
      if (price)
        headers.set(
          COST_HEADER,
          costUsd(toUsage(ctx.req.dialect, ctx.req.model!, raw), price).toFixed(8)
        );
    } catch {
      // Not JSON, so no cost header.
    }
    return new Response(text, { status: res.status, statusText: res.statusText, headers });
  },

  async after(ctx, res, usage) {
    const { tags } = tagsOf(ctx);
    const model = usage?.model || ctx.req.model || null;
    const price = usage && model ? await getPrice(model) : null;
    const cost = usage && price ? costUsd(usage, price) : null; // null when the model has no price
    const errorCode = res.status >= 400 ? errorCodeOf(res.body) : null;
    const { attempts } = stateOf(ctx);
    const traceId = recordTrace(ctx, res, usage, { attempts, errorCode, costUsd: cost, tags });
    const row = {
      request_id: ctx.requestId,
      created_at: new Date(ctx.startedAt).toISOString(),
      key_id: ctx.caller.keyId,
      key_name: ctx.caller.name,
      user_id: ctx.caller.userId,
      team: ctx.caller.team,
      dialect: ctx.req.dialect,
      path: ctx.req.path,
      model,
      stream: ctx.req.stream,
      status: res.status,
      error_code: errorCode,
      blocked_by: ctx.state.blockedBy,
      latency_ms: Date.now() - ctx.startedAt,
      ttft_ms:
        ctx.req.stream && res.status < 400 && ctx.firstByteAt
          ? ctx.firstByteAt - ctx.startedAt
          : null,
      input_tokens: usage?.inputTokens,
      output_tokens: usage?.outputTokens,
      cache_read_tokens: usage?.cacheReadTokens,
      cache_write_tokens: usage?.cacheWriteTokens,
      reasoning_tokens: usage?.reasoningTokens,
      image_output_tokens: usage?.imageOutputTokens,
      usage_estimated: usage?.estimated ?? (usage ? false : null),
      cost_usd: cost,
      attempts: attempts.map(({ model, status, ms }) => ({ model, status, ms })),
      tags,
      trace_id: traceId,
    };
    // Keys missing from row are stored as NULL.
    await pool.query(
      `INSERT INTO proxy_requests SELECT * FROM jsonb_populate_record(NULL::proxy_requests, $1)
       ON CONFLICT (request_id) DO NOTHING`,
      [row]
    );
    await flushTraces();
  },
};
