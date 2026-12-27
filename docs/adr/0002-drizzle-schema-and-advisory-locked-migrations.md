# ADR-0002: Single Drizzle Schema and Advisory-Locked Forward-Only Migrations

- **Status**: Accepted
- **Date**: 2026-12-21
- **Release Target**: 1.0.0

## Context

In earlier versions, PostgreSQL migrations ran asynchronously in the background during server boot with swallowed errors (`.catch(() => {})`) and no concurrency coordination. Starting multiple API and Scheduler replicas simultaneously could race DDL execution or serve HTTP requests before tables existed.

## Decision

1. **Single source of truth for schema**: Define all tables, columns, foreign keys, and indexes once using Drizzle ORM (`pg-core`) in modular files under `server/db/schema/` (identity, jobs, runs, security, workflows, results, system).
2. **Versioned SQL migrations**: Store SQL migrations under `server/db/migrations/`, starting from a clean 1.0.0 baseline:
   - `0000_baseline.sql`: complete PostgreSQL 18 schema and indexes.
   - `0001_roles_and_grants.sql`: least-privilege application role grants and append-only audit protections.
3. **Single advisory-locked migration runner (`npm run db:migrate`)**:
   - Acquires a PostgreSQL session advisory lock (`pg_advisory_lock`) before inspecting or applying migrations, preventing concurrent DDL races across containers.
   - Tracks applied migrations in `schema_migrations` with version, name, dialect (`postgres`), SHA-256 checksum, timestamp, and execution time.
   - Verifies SHA-256 checksums of already-applied migrations on every run and fails closed if drift is detected.
   - Forward-only policy: schema changes are always new numbered migrations; historical migrations are never edited after release.
4. **Controlled startup behavior**:
   - In HA clusters (`docker-compose.highscale.yml`), a dedicated one-shot `cronforge-migrate` service runs `node /app/app/migrate.mjs` with the schema-owner credentials (`DATABASE_ADMIN_URL` / `cf_owner`) before `cronforge-api` and `cronforge-scheduler` start (`MIGRATE_ON_START=false`).
   - In zero-config local or single-container environments (AI Studio, `npm run dev`, standalone deployments), `MIGRATE_ON_START=true` awaits migration completion before the HTTP server binds or accepts traffic. Any migration failure aborts startup with a clear error.

## Consequences

- **Positive**: Deterministic, repeatable schema rollout across PGlite and PostgreSQL 18 servers with zero startup race conditions.
- **Positive**: Automated drift detection via SHA-256 checksums and generated documentation via `npm run docs:sync`.
- **Trade-off**: Because 1.0.0 begins from a clean baseline with no pre-1.0 production data migration path, any pre-release local SQLite databases are discarded on upgrade.
