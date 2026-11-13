-- Lines the AI draws so that nothing in the map is left unconnected.
-- They are kept apart from what the user said by origin = 'ai'.
ALTER TABLE links DROP CONSTRAINT links_origin_check;
ALTER TABLE links ADD CONSTRAINT links_origin_check
    CHECK (origin IN ('user', 'accepted_suggestion', 'web', 'ai'));
