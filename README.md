# Log per-request cost and export OpenTelemetry traces for Neon AI Gateway

![](https://neon.com/api/og?title=TG9nIHBlci1yZXF1ZXN0IGNvc3QgYW5kIGV4cG9ydCBPcGVuVGVsZW1ldHJ5IHRyYWNlcyBmb3IgTmVvbiBBSSBHYXRld2F5)

An API-compatible proxy for Neon AI Gateway on a Neon Function, with a module that writes each request's caller, tags, tokens, and cost to Postgres and exports OpenTelemetry spans over OTLP/HTTP. Two schedule triggers refresh model prices and delete old rows.

Guide &rarr; https://neon.com/guides/ai-gateway-proxy-cost-logs-traces

## Get started

You need a Neon account with AI Gateway prepaid credits, the Neon CLI (`npm i -g neon@latest`), and Node.js 24.

```bash
git clone https://github.com/rishi-raj-jain/neon-ai-gateway-proxy-cost-logs-traces
cd neon-ai-gateway-proxy-cost-logs-traces
npm install
cp .env.example .env.local
neon link
neon psql -- -f schema.sql
neon psql -- -f observability.sql
node --env-file=.env.local scripts/sync-prices.ts
neon deploy
node --env-file=.env.local scripts/keys.ts create --name alice --user alice --team search
```

`neon deploy` prints the function URL, and `scripts/keys.ts` prints a proxy key once. The guide shows how to tag requests, report spend in SQL, read the cost of a request, and view traces in Jaeger.

## Files

- `src/policies/observability.ts`: the module, with tags, the cost header, the request log row, and the schedule-trigger routes
- `src/tracing.ts`: the OpenTelemetry tracer and the spans for each request
- `src/prices.ts` and `scripts/sync-prices.ts`: model prices from `https://neon.com/models.json`
- `examples/`: the OpenAI SDK, Anthropic SDK, Google Gen AI SDK, and AI SDK sending tags and reading the cost header
- The rest of `src/` is the proxy from [Run an API-compatible proxy for Neon AI Gateway on Neon Functions](https://neon.com/guides/ai-gateway-proxy-neon-functions)

## License

MIT
