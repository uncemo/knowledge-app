-- An entry being filed holds a lease: if its filing is killed (a deploy, a crash), the worker
-- puts it back in the queue once the lease is old, instead of it staying "processing" forever.
ALTER TABLE entries ADD COLUMN IF NOT EXISTS processing_started_at timestamptz;
-- Entries already being filed when this runs get a fresh lease, so they are not taken from
-- a server that is still filing them.
UPDATE entries SET processing_started_at = now()
    WHERE status = 'processing' AND processing_started_at IS NULL;

-- When the server last did each of its periodic jobs (the daily look, the daily tidy).
CREATE TABLE IF NOT EXISTS worker_runs (
    name   text PRIMARY KEY,
    ran_at timestamptz NOT NULL
);
ALTER TABLE worker_runs ENABLE ROW LEVEL SECURITY;

-- Lookups that had no index.
CREATE INDEX IF NOT EXISTS links_ended_by_entry_idx ON links (ended_by_entry_id);
CREATE INDEX IF NOT EXISTS facts_ended_by_entry_idx ON facts (ended_by_entry_id);
CREATE INDEX IF NOT EXISTS suggestions_source_entries_idx ON suggestions USING gin (source_entry_ids);
CREATE INDEX IF NOT EXISTS suggestions_source_things_idx ON suggestions USING gin (source_thing_ids);
CREATE INDEX IF NOT EXISTS thing_tags_tag_idx ON thing_tags (tag_id);
CREATE INDEX IF NOT EXISTS link_tags_tag_idx ON link_tags (tag_id);
CREATE INDEX IF NOT EXISTS entry_tags_tag_idx ON entry_tags (tag_id);
