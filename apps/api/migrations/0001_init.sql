CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- The raw thing that was captured. Kept forever as the source.
CREATE TABLE entries (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind         text NOT NULL DEFAULT 'text'
                 CHECK (kind IN ('text', 'photo', 'voice', 'link', 'pdf')),
    raw_text     text,
    file_url     text,
    source_url   text,
    status       text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'processing', 'done', 'failed')),
    error        text,
    embedding    vector(1024),
    created_at   timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz
);
CREATE INDEX entries_created_at_idx ON entries (created_at DESC);

-- Anything that can have its own page.
CREATE TABLE things (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name       text NOT NULL,
    type       text NOT NULL DEFAULT 'other'
               CHECK (type IN ('person', 'company', 'idea', 'topic', 'place', 'event', 'other')),
    summary    text,
    aliases    text[] NOT NULL DEFAULT '{}',
    -- Normalised name + aliases (lowercase, no accents, no punctuation). Used for matching.
    name_keys  text[] NOT NULL DEFAULT '{}',
    embedding  vector(1024),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX things_name_keys_idx ON things USING gin (name_keys);
CREATE INDEX things_type_idx ON things (type);

-- A named relation between two things. Ended, never deleted.
CREATE TABLE links (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source_thing_id   uuid NOT NULL REFERENCES things (id) ON DELETE CASCADE,
    target_thing_id   uuid NOT NULL REFERENCES things (id) ON DELETE CASCADE,
    relation          text NOT NULL,
    note              text,
    started_at        date,
    ended_at          date,
    entry_id          uuid REFERENCES entries (id) ON DELETE SET NULL,
    ended_by_entry_id uuid REFERENCES entries (id) ON DELETE SET NULL,
    origin            text NOT NULL DEFAULT 'user'
                      CHECK (origin IN ('user', 'accepted_suggestion', 'web')),
    created_at        timestamptz NOT NULL DEFAULT now(),
    CHECK (source_thing_id <> target_thing_id)
);
CREATE INDEX links_source_idx ON links (source_thing_id);
CREATE INDEX links_target_idx ON links (target_thing_id);
CREATE INDEX links_entry_idx ON links (entry_id);

-- A statement about one thing. Ended, never deleted.
CREATE TABLE facts (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    thing_id          uuid NOT NULL REFERENCES things (id) ON DELETE CASCADE,
    text              text NOT NULL,
    started_at        date,
    ended_at          date,
    entry_id          uuid REFERENCES entries (id) ON DELETE SET NULL,
    ended_by_entry_id uuid REFERENCES entries (id) ON DELETE SET NULL,
    origin            text NOT NULL DEFAULT 'user'
                      CHECK (origin IN ('user', 'accepted_suggestion', 'web')),
    source_url        text,
    created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX facts_thing_idx ON facts (thing_id);
CREATE INDEX facts_entry_idx ON facts (entry_id);

CREATE TABLE tags (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name       text NOT NULL UNIQUE,   -- lowercase, "/" for nesting
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE thing_tags (
    thing_id uuid NOT NULL REFERENCES things (id) ON DELETE CASCADE,
    tag_id   uuid NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
    PRIMARY KEY (thing_id, tag_id)
);
CREATE TABLE entry_tags (
    entry_id uuid NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    tag_id   uuid NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
    PRIMARY KEY (entry_id, tag_id)
);
CREATE TABLE link_tags (
    link_id uuid NOT NULL REFERENCES links (id) ON DELETE CASCADE,
    tag_id  uuid NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
    PRIMARY KEY (link_id, tag_id)
);

-- Which things an entry mentions. "created" is true when the entry made the page.
CREATE TABLE entry_things (
    entry_id uuid NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    thing_id uuid NOT NULL REFERENCES things (id) ON DELETE CASCADE,
    created  boolean NOT NULL DEFAULT false,
    PRIMARY KEY (entry_id, thing_id)
);
CREATE INDEX entry_things_thing_idx ON entry_things (thing_id);

-- AI proposals waiting for a decision. Never treated as fact until accepted.
CREATE TABLE suggestions (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind             text NOT NULL CHECK (kind IN ('idea', 'link', 'duplicate')),
    title            text NOT NULL,
    body             text,
    payload          jsonb NOT NULL DEFAULT '{}',
    source_entry_ids uuid[] NOT NULL DEFAULT '{}',
    source_thing_ids uuid[] NOT NULL DEFAULT '{}',
    status           text NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'accepted', 'dismissed', 'saved')),
    -- Stable identity of what is being proposed, so a dismissed suggestion is not proposed again.
    dedupe_key       text UNIQUE,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX suggestions_status_idx ON suggestions (status, created_at DESC);
