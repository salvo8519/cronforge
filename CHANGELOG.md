# Changelog

All notable changes to CronForge are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-21

### Architecture & Persistence
- Standardized on a single **PostgreSQL 18** SQL dialect across all environments, removing SQLite (`node:sqlite`), `server/migrations.ts`, `server/pgAdapter.ts`, and `server/repository.ts`.
- Added zero-config embedded **PGlite** (`@electric-sql/pglite@0.5.17`, PostgreSQL `18.7`) persisted at `CRONFORGE_DATA_DIR` (`./data/pg18`) when `DATABASE_URL` is unset.
- Consolidated schema definition into Drizzle ORM (`pg-core`) under `server/db/schema/` with clean forward-only SQL migrations (`0000_baseline.sql`, `0001_roles_and_grants.sql`) executed via `npm run db:migrate` with `pg_advisory_lock` and SHA-256 checksum verification.
- Migrated all backend data access to async domain repositories under `server/db/repositories/`, eliminating container-local state for sessions, single-use SSE tickets, distributed concurrency locks, leader leases, KMS keys, secrets, and audit logs.
- Enforced least-privilege runtime database role `cf_app` with database-level append-only (`SELECT`, `INSERT` only) protection on `audit_logs` and `audit_merkle_batches`, verified on both PGlite (`SET LOCAL ROLE cf_app`) and PostgreSQL 18.

### High Availability & Deployment
- Upgraded `docker-compose.highscale.yml` to `postgres:18-alpine`, added a dedicated one-shot `cronforge-migrate` job, provisioned least-privilege `cf_app` credentials via `docker/postgres/init-roles.sh`, and placed a lightweight `caddy:2-alpine` reverse proxy on port `3000` fronting 2 `cronforge-api` replicas with SSE streaming support.
- Updated `scripts/package-release.mjs` to bundle the standalone migration runner (`app/migrate.mjs`) and SQL migration files (`app/migrations/`).
- Added `Makefile` workflow targets (`make dev`, `make prod`, `make check`, `make test`, `make migrate`, `make e2e`) alongside npm scripts.

### Reliability, Security & Developer Experience
- Replaced silent catch blocks with structured Pino logging (`server/logger.ts`) and added a global Express JSON error handler plus standard JSON 404 envelope for unknown `/api/*` routes.
- Disabled `X-Powered-By` header globally and tightened security headers and API error contracts.
- Added architecture guardrail checks (`scripts/check-architecture.mjs --strict-pg`), characterization tests, split-brain multi-replica tests (`tests/problem3-split-brain.test.ts`), and Playwright E2E smoke tests (`npm run test:e2e`).
- Consolidated shared domain types into `shared/types.ts` for server and client parity and added reusable React query hooks and UI primitives (`src/hooks/`, `src/components/ui/`).
- Moved build-time and `@types/*` packages out of runtime `dependencies` into `devDependencies` and synchronized `package-lock.json` for clean `npm ci` and zero high vulnerabilities under `npm audit --omit=dev`.
- Added typed `RunnerError` handling in `rust-runner/src/error.rs` and added Architecture Decision Records under `docs/adr/`.
