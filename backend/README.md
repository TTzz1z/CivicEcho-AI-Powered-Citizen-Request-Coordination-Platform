# Tingting ticket backend

FastAPI owns authorization, ticket validation, idempotency, business state and audit history. The Orchestrator serves synchronous and streaming conversations. AI suggestions are advisory only. The Worker handles notification delivery and SLA scans.

Run with Docker Compose from the repository root. Alembic revision `0033` manages PostgreSQL 16, pgvector HNSW, pg_trgm GIN, case-insensitive username uniqueness and user phone storage. S3-compatible storage holds document bodies. The demo uses MinIO and the production overlay uses SeaweedFS with ClamAV. [Engineering](../ENGINEERING.md) · [Deployment](../docs/DEPLOYMENT.md)
