-- Hosted Postgres services such as Supabase publish every table in the public schema
-- through an automatic web API. Row level security with no policies shuts that door:
-- only the backend's own database connection can read or write. Harmless elsewhere.
ALTER TABLE entries           ENABLE ROW LEVEL SECURITY;
ALTER TABLE things            ENABLE ROW LEVEL SECURITY;
ALTER TABLE links             ENABLE ROW LEVEL SECURITY;
ALTER TABLE facts             ENABLE ROW LEVEL SECURITY;
ALTER TABLE tags              ENABLE ROW LEVEL SECURITY;
ALTER TABLE thing_tags        ENABLE ROW LEVEL SECURITY;
ALTER TABLE entry_tags        ENABLE ROW LEVEL SECURITY;
ALTER TABLE link_tags         ENABLE ROW LEVEL SECURITY;
ALTER TABLE entry_things      ENABLE ROW LEVEL SECURITY;
ALTER TABLE suggestions       ENABLE ROW LEVEL SECURITY;
ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY;
