-- The agent has a page of its own, so its opinions have a holder.
ALTER TABLE things ADD COLUMN is_agent boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX things_one_agent_idx ON things (is_agent) WHERE is_agent;

-- A photo or PDF is an object in the map. This points at the entry that holds the file.
ALTER TABLE things ADD COLUMN file_entry_id uuid REFERENCES entries (id) ON DELETE SET NULL;
CREATE INDEX things_file_entry_idx ON things (file_entry_id);
