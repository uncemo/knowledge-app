-- The owner of the map has their own page, so "I", "me" and "my" have somewhere to go.
ALTER TABLE things ADD COLUMN is_self boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX things_one_self_idx ON things (is_self) WHERE is_self;
