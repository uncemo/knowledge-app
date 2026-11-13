-- Lines change rather than disappear: "dating" becomes "ex-partner of".
-- The old line is ended and kept; the new one points back at it.
ALTER TABLE links ADD COLUMN replaces_link_id uuid REFERENCES links (id) ON DELETE SET NULL;
