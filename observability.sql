CREATE TABLE IF NOT EXISTS proxy_requests (
  request_id          text PRIMARY KEY,
  created_at          timestamptz NOT NULL,
  key_id              text NOT NULL,
  key_name            text,
  user_id             text,
  team                text,
  dialect             text NOT NULL,
  path                text NOT NULL,
  model               text,
  stream              boolean NOT NULL,
  status              integer NOT NULL,
  error_code          text,
  blocked_by          text,
  latency_ms          integer NOT NULL,
  ttft_ms             integer,
  input_tokens        integer,
  output_tokens       integer,
  cache_read_tokens   integer,
  cache_write_tokens  integer,
  reasoning_tokens    integer,
  image_output_tokens integer,
  usage_estimated     boolean,
  cost_usd            numeric(14, 8),
  attempts            jsonb NOT NULL DEFAULT '[]',
  tags                jsonb NOT NULL DEFAULT '{}',
  trace_id            text
);

CREATE INDEX IF NOT EXISTS proxy_requests_created_at_idx ON proxy_requests (created_at);
CREATE INDEX IF NOT EXISTS proxy_requests_key_idx ON proxy_requests (key_id, created_at);
CREATE INDEX IF NOT EXISTS proxy_requests_tags_idx ON proxy_requests USING gin (tags);
