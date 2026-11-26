# Tingting ticket backend

FastAPI owns authorization, ticket validation, idempotency, business state and audit history. The Orchestrator serves synchronous and streaming conversations. AI suggestions are advisory only. The Worker handles notification delivery and SLA scans.

Run with Docker Compose from the repository root. PostgreSQL 16 uses Alembic revision `0038` and the pgvector and pg_trgm extensions for retrieval. S3-compatible storage holds document bodies. The demo uses MinIO and the production overlay uses SeaweedFS with ClamAV. [Backend workflows](../docs/BACKEND_WORKFLOW.md) · [Engineering](../ENGINEERING.md) · [Deployment](../docs/DEPLOYMENT.md)
