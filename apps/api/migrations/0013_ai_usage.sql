-- What every AI call cost, so savings can be measured instead of guessed.
CREATE TABLE ai_usage (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    role          text NOT NULL,          -- extract, map, suggest, tidy, read, ask
    model         text NOT NULL,
    input_tokens  integer NOT NULL DEFAULT 0,
    output_tokens integer NOT NULL DEFAULT 0,
    cache_read    integer NOT NULL DEFAULT 0,
    cache_write   integer NOT NULL DEFAULT 0,
    batch         boolean NOT NULL DEFAULT false,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_usage_created_idx ON ai_usage (created_at DESC);
ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;

-- Work sent to the AI to be done later at half price (the daily look for suggestions).
CREATE TABLE ai_batches (
    id         text PRIMARY KEY,           -- the batch id from the API
    kind       text NOT NULL,              -- suggest
    state      jsonb NOT NULL DEFAULT '{}', -- what is needed to use the answer
    status     text NOT NULL DEFAULT 'pending', -- pending, done, failed
    created_at timestamptz NOT NULL DEFAULT now(),
    ended_at   timestamptz
);
CREATE INDEX ai_batches_status_idx ON ai_batches (status, created_at DESC);
ALTER TABLE ai_batches ENABLE ROW LEVEL SECURITY;
