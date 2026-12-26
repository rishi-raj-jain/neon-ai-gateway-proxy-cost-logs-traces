import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Attributes } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { defaultResource, detectResources, envDetector } from '@opentelemetry/resources';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { Ctx, ResponseInfo, Usage } from './types';

// Tracing is on only when an OTLP endpoint is set. The exporter reads the OTEL_EXPORTER_OTLP_* variables.
const provider =
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT || process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
    ? new TracerProvider({
        resource: defaultResource().merge(detectResources({ detectors: [envDetector] })),
        spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
      })
    : null;
const tracer = provider?.getTracer('ai-gateway-proxy');
const propagator = new W3CTraceContextPropagator();
const getter = {
  keys: (h: Headers) => [...h.keys()],
  get: (h: Headers, k: string) => h.get(k) ?? undefined,
};

// Neon sends SIGINT before it stops the function. Export what's buffered, then send SIGINT again:
// with this one-time listener gone, Node's default handler ends the process.
process.once('SIGINT', () => {
  void flushTraces().then(() => process.kill(process.pid, 'SIGINT'));
});

// gen_ai.operation.name and gen_ai.provider.name for each dialect. The provider name is the API format.
const GEN_AI: Record<string, [string, string]> = {
  chat: ['chat', 'openai'],
  responses: ['chat', 'openai'],
  anthropic: ['chat', 'anthropic'],
  gemini: ['generate_content', 'gcp.gemini'],
  embeddings: ['embeddings', 'openai'],
};

export interface Attempt {
  model: string | null;
  status: number; // 0 when the attempt threw
  startedAt: number;
  ms: number;
}

export interface TraceData {
  attempts: Attempt[];
  errorCode: string | null;
  costUsd: number | null;
  tags: Record<string, string>;
}

// Drops undefined and null values, which OpenTelemetry attributes can't hold.
const attrs = (a: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(a).filter(([, v]) => v !== undefined && v !== null)
  ) as Attributes;

/**
 * One trace per request: a SERVER span for the proxy request, a GenAI CLIENT span for the model call,
 * and an HTTP CLIENT span for each upstream attempt. Returns the trace ID.
 */
export function recordTrace(
  ctx: Ctx,
  res: ResponseInfo,
  usage: Usage | null,
  data: TraceData
): string | null {
  if (!tracer) return null;
  const end = Date.now();
  const { req } = ctx;
  const route = req.path.replace(/\/models\/[^/:]+:/, '/models/{model}:');
  const errorType = res.status >= 400 ? (data.errorCode ?? String(res.status)) : undefined;
  const gateway = new URL(process.env.NEON_AI_GATEWAY_BASE_URL ?? 'https://localhost');

  // A caller that sends a W3C traceparent header gets the proxy's spans in its own trace.
  const server = tracer.startSpan(
    `${req.method} ${route}`,
    {
      kind: SpanKind.SERVER,
      startTime: ctx.startedAt,
      attributes: attrs({
        'http.request.method': req.method,
        'http.route': route,
        'http.response.status_code': res.status,
        'error.type': errorType,
        'proxy.request_id': ctx.requestId,
        'proxy.key_id': ctx.caller.keyId,
        'proxy.user_id': ctx.caller.userId,
        'proxy.team': ctx.caller.team,
        'proxy.blocked_by': ctx.state.blockedBy,
        ...Object.fromEntries(Object.entries(data.tags).map(([k, v]) => [`proxy.tag.${k}`, v])),
      }),
    },
    propagator.extract(ROOT_CONTEXT, req.headers, getter)
  );

  const genAi = GEN_AI[req.dialect];
  if (genAi && data.attempts.length) {
    const [operation, providerName] = genAi;
    const requested = data.attempts[0].model ?? req.model; // a policy can change the model between attempts
    const model = tracer.startSpan(
      `${operation} ${requested ?? ''}`.trim(),
      {
        kind: SpanKind.CLIENT,
        startTime: data.attempts[0].startedAt,
        attributes: attrs({
          'gen_ai.operation.name': operation,
          'gen_ai.provider.name': providerName,
          'gen_ai.request.model': requested,
          'gen_ai.request.stream': req.stream || undefined,
          'gen_ai.request.max_tokens': req.body?.max_tokens ?? req.body?.max_output_tokens,
          'gen_ai.response.model': usage?.model,
          // Input counts include cached tokens, and output counts include reasoning and image tokens.
          'gen_ai.usage.input_tokens':
            usage && usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
          'gen_ai.usage.output_tokens': usage?.outputTokens,
          'gen_ai.usage.cache_read.input_tokens': usage?.cacheReadTokens || undefined,
          'gen_ai.usage.cache_write.input_tokens': usage?.cacheWriteTokens || undefined,
          'gen_ai.usage.reasoning.output_tokens': usage?.reasoningTokens || undefined,
          'gen_ai.usage.image.output_tokens': usage?.imageOutputTokens || undefined,
          'gen_ai.response.time_to_first_chunk':
            req.stream && usage && ctx.firstByteAt
              ? (ctx.firstByteAt - ctx.startedAt) / 1000
              : undefined,
          'server.address': gateway.hostname,
          'server.port': Number(gateway.port || 443),
          'error.type': errorType,
          'proxy.cost_usd': data.costUsd,
        }),
      },
      trace.setSpan(ROOT_CONTEXT, server)
    );
    data.attempts.forEach((a, i) => {
      const last = i === data.attempts.length - 1;
      const http = tracer.startSpan(
        req.method,
        {
          kind: SpanKind.CLIENT,
          startTime: a.startedAt,
          attributes: attrs({
            'http.request.method': req.method,
            'url.full': gateway.origin + req.path,
            'server.address': gateway.hostname,
            'http.response.status_code': a.status || undefined,
            'http.request.resend_count': i || undefined,
            'proxy.model': a.model, // the model this attempt sent
            'error.type':
              a.status >= 400 ? String(a.status) : a.status === 0 ? 'network_error' : undefined,
          }),
        },
        trace.setSpan(ROOT_CONTEXT, model)
      );
      if (a.status >= 400 || a.status === 0) http.setStatus({ code: SpanStatusCode.ERROR });
      http.end(last ? end : a.startedAt + a.ms);
    });
    if (errorType) model.setStatus({ code: SpanStatusCode.ERROR });
    model.end(end);
  }

  if (res.status >= 500) server.setStatus({ code: SpanStatusCode.ERROR });
  server.end(end);
  return server.spanContext().traceId;
}

/** Exports buffered spans. after() awaits it, so the export finishes inside waitUntil. */
export async function flushTraces() {
  try {
    await provider?.forceFlush();
  } catch (err) {
    // forceFlush() rejects with one error per span processor.
    const errors = (Array.isArray(err) ? err : [err]) as (Error & { code?: string })[];
    console.error(
      `[observability] trace export failed: ${errors.map((e) => e.message || e.code).join(', ')}`
    );
  }
}
