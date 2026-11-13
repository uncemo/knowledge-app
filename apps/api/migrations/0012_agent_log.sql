-- What the agent did on its own (tidying), so I can see it afterwards.
CREATE TABLE agent_log (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    text       text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_log_created_idx ON agent_log (created_at DESC);
ALTER TABLE agent_log ENABLE ROW LEVEL SECURITY;
