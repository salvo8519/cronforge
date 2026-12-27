# ADR-0001: Single PostgreSQL 18 Dialect with PGlite for Zero-Config Local Runs

- **Status**: Accepted
- **Date**: 2026-12-21
- **Release Target**: 1.0.0

## Context

Prior to release 1.0.0, CronForge maintained two parallel storage implementations:

1. Local SQLite (`node:sqlite`) used directly by ~290 prepared statements across 22 server modules.
2. A partial PostgreSQL 16 adapter (`server/pgAdapter.ts`, `server/repository.ts`) covering roughly 10 scheduler and listing operations.

This dual-dialect design created three structural defects:

- **Multi-replica split-brain**: Under `docker-compose.highscale.yml`, API replicas wrote jobs, sessions, KMS keys, and audit logs to container-local SQLite files while the scheduler polled an empty PostgreSQL database.
- **Migration drift**: Every migration in `server/migrations.ts` was authored twice (`upSqlite` and `upPostgres`), causing missing indexes and divergent constraints between engines.
- **Version mismatch**: Production HA targeted PostgreSQL 16, design plans targeted PostgreSQL 18, and newer PGlite releases bundled PostgreSQL 19.

For a single-maintainer project, keeping two SQL dialects synchronized is an unsustainable source of defects.

## Decision

1. **Standardize on PostgreSQL 18 everywhere**: Every environment uses the same PostgreSQL 18 major version:
   - Local development, AI Studio preview, and standalone single-host deployments without `DATABASE_URL`: embedded `@electric-sql/pglite` pinned strictly to `0.5.17` (PostgreSQL `18.7`), persisted on disk at `CRONFORGE_DATA_DIR` (default `./data/pg18`).
   - Production HA, Docker Compose (`docker-compose.highscale.yml`), and CI integration (`postgres-18-integration`): official `postgres:18-alpine`.
2. **Remove SQLite completely**: Delete `node:sqlite` usage, `server/migrations.ts`, `server/pgAdapter.ts`, and `server/repository.ts`. Enforce this invariant in CI with `npm run check:arch -- --strict-pg`.
3. **Route all persistence through async domain repositories**: All database access lives under `server/db/repositories/` backed by Drizzle ORM (`drizzle-orm/pg-core`), ensuring zero local state files remain in multi-replica deployments.

## Consequences

- **Positive**: One SQL dialect, one schema, one migration history, and identical query semantics between local PGlite and production PostgreSQL 18.
- **Positive**: Multi-replica API and Scheduler instances share jobs, sessions, SSE tickets, concurrency locks, leader leases, KMS keys, secrets, and the SHA-256 audit chain cleanly.
- **Trade-off**: `@electric-sql/pglite` must remain pinned to a release matching PostgreSQL 18 (`0.5.17` = PG `18.7`) and verified by automated `SHOW server_version` tests before upgrading.
