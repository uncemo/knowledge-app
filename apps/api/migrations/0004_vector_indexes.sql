-- The map is meant to get very large. These keep "most similar" lookups fast as it grows.
CREATE INDEX things_embedding_idx ON things USING hnsw (embedding vector_cosine_ops);
CREATE INDEX entries_embedding_idx ON entries USING hnsw (embedding vector_cosine_ops);
