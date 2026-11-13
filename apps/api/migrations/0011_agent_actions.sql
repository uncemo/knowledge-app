-- The agent asks before deleting. A deletion waiting for a yes is kept like any other
-- suggestion, with kind 'delete'.
ALTER TABLE suggestions DROP CONSTRAINT suggestions_kind_check;
ALTER TABLE suggestions ADD CONSTRAINT suggestions_kind_check
    CHECK (kind IN ('idea', 'link', 'duplicate', 'delete'));
