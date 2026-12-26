import { defineConfig } from '@neon/config/v1';

export default defineConfig({
  aiGateway: true,
  functions: {
    proxy: {
      name: 'AI Gateway proxy',
      source: './src/index.ts',
      env: {
        OTEL_EXPORTER_OTLP_ENDPOINT: {
          value: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
          required: false,
          type: 'config',
        },
        OTEL_EXPORTER_OTLP_HEADERS: {
          value: process.env.OTEL_EXPORTER_OTLP_HEADERS,
          required: false,
        },
        OTEL_SERVICE_NAME: {
          value: process.env.OTEL_SERVICE_NAME || 'ai-gateway-proxy',
          required: true,
          type: 'config',
        },
        LOG_RETENTION_DAYS: {
          value: process.env.LOG_RETENTION_DAYS || '30',
          required: true,
          type: 'config',
        },
      },
    },
  },
  triggers: {
    'sync-model-prices': {
      type: 'schedule',
      function: 'proxy',
      cron: '0 3 * * *',
      functionPath: '/_proxy/observability/sync-prices',
    },
    'prune-request-log': {
      type: 'schedule',
      function: 'proxy',
      cron: '30 3 * * *',
      functionPath: '/_proxy/observability/prune',
    },
  },
});
