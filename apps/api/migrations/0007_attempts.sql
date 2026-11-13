-- How many times the server has tried to file an entry, so it can retry by itself and give up eventually.
ALTER TABLE entries ADD COLUMN attempts integer NOT NULL DEFAULT 0;
