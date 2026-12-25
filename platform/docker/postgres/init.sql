-- Local development bootstrap. Extensions required by Phase 1+ and pgvector for future embeddings.
create extension if not exists pgcrypto;
create extension if not exists vector;
