# CronForge 1.0.0 Quality, Stability, and Single-Dialect PostgreSQL 18 Plan

Date: 2026-12-08
Status: Proposed design plan (no project code, schema, or dependency changes made in this phase)
Target release: CronForge 1.0.0
Maintainer model: Single maintainer assisted by coding agents (every architectural choice optimizes for minimal parallel surfaces to keep in sync)

---

## 1. Part 1 Environment Verification Results

All runtime spikes were executed exclusively inside `/tmp/spike` (outside the repository) and `/tmp/spike` was deleted at completion. No files in the project workspace, `package.json`, `package-lock.json`, or connected databases were modified.

Environment observed in AI Studio:
- Runtime: Node.js `v22.23.5`, npm `10.9.9` (note: `package.json` declares `"engines": { "node": ">=26" }` and GitHub Actions uses Node `26`).
- Components **not verified in AI Studio**: Rust toolchain (`cargo test`, `cargo fmt`, `cargo clippy` in `rust-runner/`), standalone Remote Agent daemon (`agent/worker.ts` against NATS/HTTPS), Docker Engine / Docker Compose runtime (`Dockerfile`, `docker-compose.highscale.yml`), and live GitHub Actions workflow execution.

### 1.1 Exact Package Versions Tested in `/tmp/spike`

| Package | Resolved Version | Purpose |
|---|---|---|
| `@electric-sql/pglite` | `0.5.17` | Embedded PostgreSQL 18.7 in WebAssembly |
| `drizzle-orm` | `0.45.4` | Typed PostgreSQL schema, query builder, and migrator |
| `drizzle-kit` | `0.31.11` | SQL migration generator from `drizzle-orm/pg-core` |
| `pg` | `8.23.1` | Production PostgreSQL driver (`node-postgres`) |
| `tsx` | `4.23.15` | TypeScript runtime used by `npm run dev` |
| `typescript` | `7.0.2` | TypeScript compiler (matches project `devDependencies`) |

### 1.2 Verification Checklist (a through h)

#### (a) Official PGlite Release on PostgreSQL 18 and `SELECT version()`
- Official source: GitHub Releases for `electric-sql/pglite` (`https://api.github.com/repos/electric-sql/pglite/releases`):
  - `2026-11-19` `@electric-sql/pglite@0.5.17`: `- 0239150: upgrade to PostgreSQL 18.7`
  - `2026-11-23` `@electric-sql/pglite@0.6.0`: `- c8695fb: PostgreSQL 19.0` (0.6.0 through 0.6.2 run PostgreSQL 19.0)
- Decision: Pin `@electric-sql/pglite` to **`0.5.17`** (exact pin, no caret/tilde) to stay on PostgreSQL 18.
- Command run in `/tmp/spike`:
  ```bash
  /tmp/spike/node_modules/.bin/tsx /tmp/spike/verify-pglite-1.ts
  ```
- Real output:
  ```text
  (a) SELECT version(): PostgreSQL 18.7 (PGlite 0.5.17) on wasm32-unknown-emscripten, compiled by emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 6.0.13 (e13ee988ce3d87a738dd8f3661d02223308c412a), 32-bit
  ```

#### (b) Persistence Across Process Restarts
- Process 1 initialized `new PGlite('/tmp/spike/pgdata')`, applied migrations, inserted one `jobs` row (`Nightly ERP Export`) and one `audit_logs` row (`JOB_CREATED`), and called `await client.close()`.
- Process 2 (separate `tsx` invocation) reopened `/tmp/spike/pgdata` and queried both tables.
- Real output:
  ```text
  (b) Reopened after process restart in 469ms | query=8.86ms | jobs=1 (Nightly ERP Export) | audit_logs=1 (JOB_CREATED)
  ```

#### (c) `drizzle-kit generate` and Drizzle Migrator on PGlite
- Command run:
  ```bash
  /tmp/spike/node_modules/.bin/drizzle-kit generate --config=/tmp/spike/drizzle.config.ts
  ```
- Real output:
  ```text
  Reading config file '/tmp/spike/drizzle.config.ts'
  2 tables
  audit_logs 5 columns 0 indexes 0 fks
  jobs 5 columns 0 indexes 0 fks
  Your SQL migration file -> /tmp/spike/drizzle/0000_needy_violations.sql
  ```
- Migration application via `migrate(db, { migrationsFolder: '/tmp/spike/drizzle' })` from `drizzle-orm/pglite/migrator`:
  ```text
  (c) Drizzle migrate applied in 28ms
  (c) Tracking rows in drizzle.__drizzle_migrations: 1
  ```

#### (d) Driver Portability Between `drizzle-orm/pglite` and `drizzle-orm/node-postgres`
- Tested both direct query functions and transactional helpers (`db.transaction(...)` with `SET LOCAL ROLE`) against a single shared type:
  ```ts
  import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
  export type SharedPgDb = PgDatabase<PgQueryResultHKT, typeof schema>;
  ```
- Command run:
  ```bash
  /tmp/spike/node_modules/.bin/tsc -p /tmp/spike/tsconfig.json --noEmit
  ```
- Real output:
  - Both `drizzlePglite(client, { schema })` and `drizzlePg(pool, { schema })` satisfy `SharedPgDb` under `strict: true` with zero compilation errors, including inside `.transaction(async (tx) => ...)`. Note: using a union type (`PgliteDatabase | NodePgDatabase`) works for flat queries, while typing repositories against `PgDatabase<PgQueryResultHKT, typeof schema>` avoids union call-signature friction on `.transaction()`.

#### (e) Node HTTP Server Started via `tsx` Using PGlite
- Started an `http.createServer` process under `/tmp/spike/node_modules/.bin/tsx` backed by PGlite + Drizzle + `SET LOCAL ROLE cf_app`, then executed HTTP `POST /jobs` and `GET /jobs`.
- Real output:
  ```text
  (e) tsx HTTP server POST /jobs (201): {"ok":true,"job":{"id":"job-http-1","name":"HTTP Created Job","cronExpression":"*/5 * * * *","status":"ACTIVE","createdAt":"2026-12-08T12:33:14.725Z"}}
  (e) tsx HTTP server GET  /jobs (200): {"ok":true,"count":2,"names":["Nightly ERP Export","HTTP Created Job"]}
  ```

#### (f) Least-Privilege Application Role and Append-Only Audit Enforcement on PGlite
- Provisioned role `cf_app` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`), revoked `CREATE ON SCHEMA public FROM PUBLIC`, granted `SELECT, INSERT, UPDATE, DELETE` on `public.jobs`, granted `SELECT, INSERT` only on `public.audit_logs` (with explicit `REVOKE UPDATE, DELETE, TRUNCATE`), and granted `USAGE, SELECT` on `public.audit_logs_id_seq`.
- Inside `db.transaction(...)`, executed `SET LOCAL ROLE cf_app` and tested permitted and forbidden statements (wrapping forbidden operations in `SAVEPOINT`s to continue inspecting within the same transaction).
- Real output:
  ```text
  (f) Inside tx role check: { current_user: 'cf_app', session_user: 'postgres' }
  (f) cf_app INSERT+SELECT on audit_logs OK, count = 1
  (f-detail) UPDATE audit_logs => permission denied for table audit_logs
  (f-detail) DELETE audit_logs => permission denied for table audit_logs
  (f-detail) CREATE TABLE => permission denied for schema public
  (f-detail) ALTER TABLE => must be owner of table jobs
  (f) After tx role reset: { current_user: 'postgres', session_user: 'postgres' }
  ```

#### (g) Official PostgreSQL 18 Docker Image and Cloud SQL Support
- Docker Hub official image check (`https://hub.docker.com/v2/repositories/library/postgres/tags/18-alpine`):
  ```text
  { name: '18-alpine', tag_status: 'active', last_updated: '2026-12-08T07:08:57.335762Z', digest: 'sha256:4239b4eefbca93fc6c...', archs: ['amd64', 'ppc64le', '386', 's390x', 'arm', 'arm64', 'riscv64', ...] }
  ```
- Important PostgreSQL 18 Docker volume change: starting with `postgres:18`, the official Docker image stores cluster data under `/var/lib/postgresql/18/docker` and expects volumes mounted at `/var/lib/postgresql` rather than `/var/lib/postgresql/data`. `docker-compose.highscale.yml` must update its volume target accordingly.
- Google Cloud SQL for PostgreSQL: official Google Cloud documentation confirms PostgreSQL 18 is supported as a major database version in Cloud SQL for PostgreSQL (including PG 18 AIO flags such as `io_method` and `io_workers`).

#### (h) Measured Limits and Operational Characteristics of PGlite 0.5.17

| Metric | Measured Value in AI Studio | Engineering Implication |
|---|---|---|
| Cold cluster init (`initdb` on empty dir) | `3820 ms` | Acceptable for first dev boot; do not spawn a new cold PGlite per individual test case |
| Warm reopen (existing `/tmp/spike/pgdata`) | `469 ms` | Fast enough for `npm run dev` restart |
| Migration execution (2 tables) | `28 ms` | Negligible overhead |
| Simple query latency | `8.86 ms` (first query), `1.70 ms` (5 queued `Promise.all` queries) | Adequate for dev, preview, and single-node console |
| Cold-init RSS memory | `730 MB` total (`+557 MB` RSS delta; V8 heap `34 MB`) | WASM linear memory sits outside V8 heap; parallel test files must share a single PGlite instance (with schema/table truncation or savepoint rollback) or run serially to prevent OOM |
| Warm-reopen RSS memory | `381 MB` total (`+215 MB` RSS delta) | Fits comfortably in AI Studio and local dev laptops |
| Empty cluster disk footprint (`du -sh`) | `39 MB` | Much larger than SQLite (~200 KB) due to PG 18 WAL/catalogs; `data/` must remain gitignored |
| Advisory locks (`pg_try_advisory_lock`) | Supported (`{ locked: true, unlocked: true }`) | Migration locking works identically across PGlite and PostgreSQL server |
| Concurrency model | Strictly single connection, single OS process | Queries serialize cleanly via internal queue; concurrent transactions cannot overlap; two OS processes cannot open the same PGlite directory concurrently (multi-replica always requires `DATABASE_URL`) |

---

## 2. Current State Audit

### 2.1 Migration Inventory (`server/migrations.ts`)

`server/migrations.ts` is 1,354 lines long and defines 6 migrations creating **30 application tables** plus `schema_migrations` (31 tables total). In addition, `server/pgAdapter.ts:149` creates an untracked 32nd table (`cluster_audit_mirror`) outside the migration engine inside `PostgresPersistenceAdapter.ensureHaSchema()`.

| Version | Name | Lines | SQLite Tables Created | PG Tables Created | Alters (SQLite vs PG) | Indexes (SQLite vs PG) | Dialect Drift / Notes |
|---|---|---|---|---|---|---|---|
| 1 | `0001_initial_core_schema` | 28-546 | 20 (`roles`, `users`, `sessions`, `api_keys`, `kms_keys`, `jobs`, `job_versions`, `job_runs`, `job_run_logs`, `job_dlq`, `secrets_vault`, `webhooks`, `webhook_deliveries`, `audit_logs`, `backups`, `system_settings`, `allowed_mounts`, `remote_agents`, `agent_enrollment_tokens`, `agent_dispatch_queue`) | 20 (same set) | None | 4 vs 4 | `upSqlite` is a JS function; `upPostgres` is `string[]`; no `downPostgres` |
| 2 | `0002_enterprise_ha_dag_fleet` | 547-666 | 3 (`job_dependencies`, `cluster_leases`, `agent_release_manifests`) | 3 (same set) | SQLite uses `ensureSqliteColumn()` helper on `job_runs`, `remote_agents`, `webhook_deliveries`; PG uses `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` | 6 vs 6 | Duplicated DDL logic |
| 3 | `0003_xcom_ed25519_mtls_otel` | 667-739 | 1 (`workflow_xcom`) | 1 (`workflow_xcom`) | `agent_release_manifests`, `remote_agents`, `job_runs` | 3 vs 3 | Duplicated DDL logic |
| 4 | `0004_high_scale_garage_merkle_indexes` | 740-831 | 2 (`audit_merkle_batches`, `rate_limit_buckets`) | 2 (same set) | `job_runs`, `workflow_xcom` | 6 vs 6 | Duplicated DDL logic |
| 5 | `0005_async_results_outbox_actions` | 832-1012 | 4 (`run_results`, `run_artifacts`, `state_outbox_events`, `state_transition_rules`) | 4 (same set) | None | **7 vs 4** | **Confirmed schema drift**: 3 indexes (`idx_run_results_state`, `idx_state_outbox_run`, `idx_state_rules_event`, lines 866, 905, 921) exist in `upSqlite` and are missing in `upPostgres` (lines 932-1011) |
| 6 | `v6_schedule_blackouts_holidays_and_misfire_policy` | 1013-1354 | 0 | 0 (plus `schema_migrations` helper) | `jobs` (`misfire_policy`, `misfire_grace_sec`, `holiday_calendar`, `blackout_windows_json`) | 0 vs 0 | Naming breaks `000N_` convention |

Multi-tenancy check: searched all 30 tables in `server/migrations.ts` for `tenant_id`, `organization_id`, `org_id`, `workspace_id`, and `owner_id`. Result: **0 matches**. CronForge is a single-organization control plane with RBAC permissions (`roles.permissions_json`), not a multi-tenant SaaS. Per-tenant Row-Level Security (RLS) is confirmed unnecessary.

### 2.2 Database Access Points per File

Audit across all TypeScript files under `server.ts` and `server/`:
- **24 files** contain direct SQLite calls (`342` total `.prepare(` + `db.exec(` calls).
- Excluding the two infrastructure files (`server/migrations.ts` with 32 calls and `server/repository.ts` with 17 calls), **22 application files** contain **293 direct SQLite calls**.
- `DbRepository` (`server/repository.ts:73-88`) defines **13 async methods** (`queryOne`, `queryAll`, `execute`, `getSetting`, `setSetting`, `claimDueJobsWindow`, `batchInsertRunLogs`, `queryJobsPaginated`, `queryRunsPaginated`, `queryAuditPaginated`, `incrementRateLimitBucket`, `getMigrationStatus`, `healthCheck`), of which only **6 call sites** across **5 files** are invoked anywhere in the codebase.

| File | `.prepare(` | `db.exec(` | Total Direct SQLite | `repository.*` Calls | File Lines | Domain Area |
|---|---|---|---|---|---|---|
| `server/db.ts` | 32 | 7 | 39 | 0 | 551 | Bootstrap, settings, audit append, seed |
| `server/resultDelivery.ts` | 30 | 6 | 36 | 0 | 1,313 | Async results, artifacts, outbox, rules |
| `server/migrations.ts` | 10 | 22 | 32 | 0 | 1,354 | Schema migrations (infra) |
| `server/routes/jobsRunsRoutes.ts` | 28 | 0 | 28 | 2 | 1,064 | Jobs, versions, runs, DLQ |
| `server/routes/secretsWebhooksKeys.ts` | 27 | 0 | 27 | 0 | 626 | Vault, webhooks, API keys, users, roles |
| `server/agentTransport.ts` | 26 | 0 | 26 | 0 | 928 | Remote agents, enrollment, dispatch queue |
| `server/backups.ts` | 26 | 0 | 26 | 0 | 412 | Backup export/restore |
| `server/executor.ts` | 25 | 0 | 25 | 0 | 1,771 | Run lifecycle, concurrency, execution |
| `server/repository.ts` | 14 | 3 | 17 | 0 | 631 | Repository abstraction (infra) |
| `server/dag.ts` | 13 | 0 | 13 | 0 | 334 | DAG dependencies |
| `server/platform.ts` | 13 | 0 | 13 | 0 | 682 | Auth, sessions, API key auth, health |
| `server/kms.ts` | 11 | 0 | 11 | 0 | 185 | KMS keys and rotation |
| `server/logBatcher.ts` | 5 | 3 | 8 | 1 | 218 | Run log batching |
| `server/merkleAudit.ts` | 8 | 0 | 8 | 0 | 223 | Audit Merkle batches |
| `server/routes/securityAdminRoutes.ts` | 8 | 0 | 8 | 0 | 310 | Security admin, allowed mounts |
| `server/metrics.ts` | 6 | 0 | 6 | 0 | 93 | Prometheus metrics |
| `server/webhooks.ts` | 5 | 0 | 5 | 0 | 413 | Webhook deliveries and retries |
| `server/clusterLeader.ts` | 4 | 0 | 4 | 0 | 169 | Leader election lease |
| `server/scheduler.ts` | 3 | 0 | 3 | 1 | 286 | Cron scheduler tick & recompute |
| `server/xcom.ts` | 3 | 0 | 3 | 0 | 283 | Workflow XCom |
| `server/retention.ts` | 1 | 0 | 1 | 0 | 201 | Data retention pruning |
| `server/routes/auditLogsRoutes.ts` | 1 | 0 | 1 | 1 | 131 | Audit list & verify |
| `server/routes/fleetUpdates.ts` | 1 | 0 | 1 | 0 | 247 | Agent release manifests |
| `server/routes/highScaleRoutes.ts` | 1 | 0 | 1 | 0 | 143 | Garage / JetStream controls |
| `server/routes/migrationsTelemetry.ts` | 0 | 0 | 0 | 1 | 228 | Migration & telemetry endpoints |
| **Total (all 25 files)** | **301** | **41** | **342** | **6** | | **22 app files = 293 direct SQLite calls** |

The 6 existing `repository.*` call sites are:
1. `server/logBatcher.ts:95` (`batchInsertRunLogs`)
2. `server/routes/auditLogsRoutes.ts:24` (`queryAuditPaginated`)
3. `server/routes/jobsRunsRoutes.ts:147` (`queryJobsPaginated`)
4. `server/routes/jobsRunsRoutes.ts:814` (`queryRunsPaginated`)
5. `server/routes/migrationsTelemetry.ts:34` (`healthCheck`)
6. `server/scheduler.ts:176` (`claimDueJobsWindow`)

### 2.3 Confirmation of Problems 1, 2, and 3

1. **Problem 1 (Dual Dialect): CONFIRMED.**
   - `server/migrations.ts:6-17` defines `upSqlite: (db: DatabaseSync) => void` alongside `upPostgres: string[]`, duplicating DDL across all 6 migrations.
   - Real drift is already present: migration v5 creates 7 indexes on SQLite (`server/migrations.ts:864-921`) but only 4 on PostgreSQL (`server/migrations.ts:955-990`).
   - `server/db.ts:179-183` invokes `void this.migrations.applyPendingPostgres(this.pgAdapter).catch(() => {})` asynchronously and swallows errors; `seedDefaults()` (`server/db.ts:134`) only seeds SQLite.

2. **Problem 2 (Partial PostgreSQL Mode): CONFIRMED — even more severe than estimated.**
   - `PostgresRepository` implements 13 methods (`server/repository.ts`), only 6 call sites use `store.repository.*`, and 293 direct SQLite calls remain across 22 files.
   - Contradiction on a single route file: `GET /api/v1/jobs` (`server/routes/jobsRunsRoutes.ts:147`) queries `store.repository.queryJobsPaginated` (PostgreSQL when `DATABASE_URL` is set), while `POST /api/v1/jobs` (`server/routes/jobsRunsRoutes.ts:220,240,288`) writes to `store.db.prepare(...)` (local SQLite).
   - Contradiction inside a single scheduler tick: `CronScheduler.tick()` (`server/scheduler.ts:176`) claims due jobs via `store.repository.claimDueJobsWindow` (PostgreSQL), and line 177 immediately updates `next_run_at` on `store.db.prepare(...)` (SQLite), while `recomputeNextRuns()` (`server/scheduler.ts:80-110`) reads and writes local SQLite only.

3. **Problem 3 (Split-Brain in `docker-compose.highscale.yml`): CONFIRMED AND REPRODUCED.**
   - `docker-compose.highscale.yml:71-133` runs `cronforge-api` (`replicas: 2`, `CRONFORGE_ROLE: api`) and `cronforge-scheduler` (`CRONFORGE_ROLE: scheduler`) as separate containers with `DATABASE_URL` pointing to `postgres:16-alpine` and no shared SQLite volume.
   - Reproduction run in `/tmp/spike/repro-problem-3.ts` using CronForge's real `ControlPlaneDb` with two separate SQLite files (`replica-api.db` and `replica-scheduler.db`) vs a shared PGlite 18.7 store:
     ```text
     PROBLEM_3_SQLITE_SPLIT: { apiCreatedInLocalSqlite: true, schedulerClaimsFromOwnStore: false, splitBrainConfirmed: true }
     PROBLEM_3_SHARED_PG18: { apiCreatedInSharedPg: true, schedulerSeesSameJob: true }
     ```
   - A job created on `cronforge-api` replica 1 is written to its container-local SQLite file and is invisible both to `cronforge-api` replica 2 and to `cronforge-scheduler`.

#### 2.3.1 Verification of Additional Multi-Replica and API Review Findings

| Claim Reviewed | Verdict | Code / Runtime Evidence |
|---|---|---|
| Login sessions stay in local SQLite per replica | **CONFIRMED** | `server/platform.ts:278, 285, 359, 514, 630` read, insert, and delete `sessions` directly via `store.db.prepare(...)`. A session created on API replica 1 is unknown on replica 2, causing random logouts. |
| KMS keys stay in local SQLite per replica | **CONFIRMED** | `server/kms.ts:17, 29, 42, 81, 84, 87, 133-153` run all 11 queries via `this.store.db.prepare(...)`. Each replica seeds a distinct random `salt_hex` in `kms_keys`, so secrets encrypted on replica 1 fail decryption on replica 2 even with an identical `CRONFORGE_MASTER_KEY`. |
| Audit hash chain fragments per replica | **CONFIRMED** | `server/db.ts:199-229` (`appendAudit`) reads `MAX(id)` and inserts into local SQLite. Each replica maintains an independent hash chain; `cluster_audit_mirror` created in `server/pgAdapter.ts:149` is never written to. |
| Leader election runs locally per scheduler so multiple schedulers double-fire | **PARTIALLY REFUTED (NUANCED)** | When `DATABASE_URL` is configured, `ClusterLeaderCoordinator.tryAcquireOrRenew()` (`server/clusterLeader.ts:63-75`) **does** call `store.pgAdapter.acquireOrRenewLease()` against PostgreSQL `cluster_leases` (atomic `INSERT ... ON CONFLICT DO UPDATE`), and `isLeader()` (`line 156-162`) fails closed (`false`) if PostgreSQL is unreachable. **However**, `clusterLeader.ts` retains a dead dual-dialect SQLite path (`acquireOrRenewSqlite` at lines `90-143`, `releaseSyncSqlite` called unconditionally in `stop()` at line `56`), AND `server.ts:38` unconditionally passes `{ startScheduler: true }`, causing `cronforge-api` containers to start `CronScheduler` and compete for the lease despite `CRONFORGE_ROLE=api`. |
| Three PostgreSQL major versions coexist (16, 18, 19.0) | **CONFIRMED** | `docker-compose.highscale.yml:13` uses `postgres:16-alpine`; target architecture is PostgreSQL 18; latest `@electric-sql/pglite@0.6.2` bundles PostgreSQL `19.0`. Unified decision: **single PostgreSQL 18 everywhere** (`@electric-sql/pglite@0.5.17` = PG `18.7`, `postgres:18-alpine`, Cloud SQL PG 18), enforced by an automated `SHOW server_version` (`18.*`) test. |
| Non-existent `/api/*` endpoints return HTML instead of JSON | **CONFIRMED (WORSE IN DEV)** | Live check `curl -i http://localhost:3000/api/v1/does-not-exist` returned **`HTTP/1.1 200 OK`** with `Content-Type: text/html` (`<!doctype html>`) because Vite SPA middleware (`server.ts:74-78`) intercepts unmatched `/api/*` paths. In production (`server.ts:98-102`), Express returns default `404` HTML because `server/platform.ts` has no `/api/*` JSON 404 handler. The response also exposes `X-Powered-By: Express`. |
| ~97 empty or silent `catch` blocks hide real failures | **CONFIRMED (RECONCILED)** | Static scan across `server.ts`, `server/`, and `agent/`: **38** strictly empty `catch {}` blocks + **23** empty `.catch(() => {})` promise handlers; counting all `catch` blocks that neither rethrow nor log/respond yields **90** + **23** = **113** silent error paths (`server/executor.ts` 18, `agent/worker.ts` 12, `server/nativeConnectors.ts` 11, `server/jetstream.ts` 10, `server/agentTransport.ts` 7, `server/resultDelivery.ts` 7, `server/db.ts` 6, `server/scheduler.ts` 5). |
| No automated tests run against real PostgreSQL | **CONFIRMED** | All 51 tests across 9 suites in `tests/` execute against SQLite only; none run against PGlite or PostgreSQL server, which is why Problems 1-3 escaped CI. |

### 2.4 Maintenance Scaffolding Assessment (Points 1 to 7)

#### 1. Error Handling
- **(a) Today**: `server/platform.ts:107-117` defines `sendErr(req, res, status, code, message, details)`. Routes invoke `sendErr` 139 times with 57 ad-hoc string codes (`VALIDATION_ERROR`, `JOBS_QUERY_FAILED`, `INVALID_CRON`, etc.). `src/lib/api.ts:63-72` defines `ApiError`. `rust-runner/src/main.rs:20-50` returns `Result<String, String>` and prints manually escaped JSON strings to stderr. `agent/worker.ts` logs ad-hoc strings via `console.error`.
- **(b) Missing / Duplicated**: No typed `AppError` hierarchy on the server; no Express 4-argument error middleware (`(err, req, res, next)`) — in Express 5 unhandled async rejections fall through to Express's default HTML error handler instead of `ApiResponseEnvelope`; no JSON 404 catch-all for `/api/*` (returning `200 text/html` in dev via Vite SPA fallback and `404 text/html` in prod); `X-Powered-By: Express` not disabled; no `process.on('uncaughtException')` or `process.on('unhandledRejection')` handlers; **113** silent/swallowed error paths across `server/` and `agent/` (38 strictly empty `catch {}` blocks, 23 empty `.catch(() => {})` handlers, and 90 `catch` blocks that neither throw nor log, including silent PG migration failure at `server/db.ts:180`); error codes are not cataloged or mapped to bilingual EN/IT user messages; `rust-runner` uses `Result<String, String>` and `.expect()` instead of a typed error enum.
- **(c) Simplest Solution & Maintenance Savings**:
  - Introduce `server/errors.ts` with a single `AppError` base class (`code: ErrorCode`, `httpStatus`, `i18nKey`, `details`, `cause`) and small domain subclasses (`ValidationError`, `AuthError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `RateLimitError`, `ExternalDependencyError`), backed by one typed `ERROR_CATALOG` (`shared/errorCatalog.ts`) mapping each `ErrorCode` to HTTP status and EN/IT translation keys.
  - Register one `/api/*` JSON 404 handler, one Express 4-argument error middleware, and `app.disable('x-powered-by')` in `server/platform.ts`, plus process-level `uncaughtException` / `unhandledRejection` handlers in `server.ts` and `agent/worker.ts`.
  - In `rust-runner/`, use `thiserror` (or a small `RunnerError` enum implementing `std::error::Error`) and serialize error events via `serde_json` instead of manual string escaping.
  - Savings: Eliminates ~139 manual `try/catch -> sendErr` wrappers across route files, prevents leaking HTML stack traces or SPA HTML on unknown API endpoints under Express 5, and guarantees every API error renders consistently in EN and IT.

#### 2. Centralized Configuration
- **(a) Today**: `server.ts:1` loads `dotenv/config`. Environment variables are read directly via `process.env.*` in **67 places across 16 files** (`agent/worker.ts` 14, `server/db.ts` 10, `server/garageStorage.ts` 7, `server/resultDelivery.ts` 5, `server/seedCatalog.ts` 5, `server.ts` 4, `server/executor.ts` 4, `server/jetstream.ts` 3, `server/kms.ts` 3, `server/platform.ts` 3, `server/agentTransport.ts` 2, `server/ed25519.ts` 2, `vite.config.ts` 2, `server/clusterLeader.ts` 1, `server/pgAdapter.ts` 1, `server/security.ts` 1). `.env.example` lists 33 variables; `scripts/sync-docs.ts` documents env vars from `.env.example`.
- **(b) Missing / Duplicated**: No startup validation schema; invalid numbers or malformed URLs fail late or fall back silently; **47 distinct `process.env.*` names** appear in code, of which ~15 app/agent variables (`CRONFORGE_DB_PATH`, `CRONFORGE_ARTIFACTS_DIR`, `CRONFORGE_AGENT_NAME`, `CRONFORGE_AGENT_TOKEN`, `CRONFORGE_AGENT_VERSION`, `CRONFORGE_ENROLL_TOKEN`, `CRONFORGE_SERVER_URL`, `CRONFORGE_RELEASE_PUBLIC_KEY_PEM`, `CRONFORGE_RELEASE_SIGNING_PRIVATE_KEY_PEM`, `NATS_STREAM`, `HOST`, `DISABLE_HMR`, etc.) are missing from `.env.example`, while 6 variables in `.env.example` (`APP_URL`, `GARAGE_S3_FORCE_PATH_STYLE`, `DEV_*`) are not read by `server/` or `agent/` code.
- **(c) Simplest Solution & Maintenance Savings**:
  - Create `server/config.ts` (and `agent/config.ts` sharing common schema helpers) validating `process.env` once at startup with Zod (already a dependency at `^4.6.7`), failing fast with a clear list of missing/invalid keys.
  - Drive `.env.example` check and `docs-site/docs/*/generated/environment-variables.md` directly from the Zod schema metadata inside `scripts/sync-docs.ts`.
  - Savings: Eliminates config drift across 16 files, `.env.example`, and docs; turns silent misconfigurations into immediate startup diagnostics.

#### 3. Logging and Observability
- **(a) Today**: 27 raw `console.log`/`warn`/`error` calls across `server/` and `agent/`. `server/platform.ts:232-245` assigns `req.requestId` and `X-Request-Id`. `server/telemetry.ts` records W3C trace contexts. `server/platform.ts:331-347` serves `/api/v1/health`.
- **(b) Missing / Duplicated**: No structured logger (`pino`), no log levels, no request-scoped child logger attaching `requestId`/`traceId`, and no automatic secret redaction in application logs (`redactSecrets` is only used on job output). `/api/v1/health` hardcodes `status: 'healthy'` without checking database connectivity, applied migrations, or required dependencies (`repository.healthCheck()` is never called there).
- **(c) Simplest Solution & Maintenance Savings**:
  - Add `pino` (zero-config JSON logger, fast, native `redact` paths for `authorization`, `cookie`, `password`, `token`, `secret`, `masterKey`, `databaseUrl`) in `server/logger.ts` and attach child loggers carrying `{ requestId, traceId }` on HTTP requests and `{ runId, jobId }` inside executor/scheduler/agent workflows.
  - Make `/api/v1/health` async and call `db.healthCheck()` (`SELECT 1`, migration version/pending count, dialect `pglite | postgres`, role, NATS/Garage status when configured), returning `503` with `status: 'degraded'` or `'unhealthy'` when the DB is unreachable or migrations are behind.
  - Savings: One searchable JSON log pipeline across multi-replica Docker/Cloud Run instances; real liveness/readiness signal for orchestrators and load balancers.

#### 4. Formatting, Linting, and Type Checking
- **(a) Today**: `package.json:22` runs `"lint": "tsc --noEmit"`. `tsconfig.json` does **not** set `"strict": true` (despite `README.md` and `AGENTS.md:58` stating strict TypeScript). Note: testing with a temporary strict config showed the codebase already has 0 real strict type errors once `vite/client` and `node` types are included. `.github/workflows/ci.yml:93` runs `cargo test --locked --verbose` and `cargo build --locked --release`, without `cargo fmt --check` or `cargo clippy`.
- **(b) Missing / Duplicated**: No linter or formatter for TypeScript (`biome.json`, ESLint, Prettier all missing); `"strict": true` omitted from `tsconfig.json`; no `cargo fmt --check` or `cargo clippy -- -D warnings` in CI; no `make lint` / `make format`.
- **(c) Simplest Solution & Maintenance Savings**:
  - Add **Biome** (`@biomejs/biome`) as a single tool for TypeScript/TSX/JSON formatting and linting (`biome.json`), replacing the need to maintain ESLint + Prettier + plugins.
  - Set `"strict": true`, `"noFallthroughCasesInSwitch": true`, and `"noImplicitOverride": true` in `tsconfig.json`.
  - Add `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings` to `ci.yml` (`rust-runner-matrix` job) and `Makefile`.
  - Savings: One config file (`biome.json`) and one fast command (`make lint` / `make format`) across server, UI, scripts, and agent.

#### 5. Automated Architecture Rules in CI
- **(a) Today**: Architectural boundaries are documented in prose (`AGENTS.md`) only; nothing enforces them automatically in CI.
- **(b) Missing / Duplicated**: Any future PR or coding agent can re-introduce `process.env.*` in routes, raw SQL in services, or cross-layer imports (`src/` importing `server/`, routes importing Drizzle table definitions directly).
- **(c) Simplest Solution & Maintenance Savings**:
  - Add a lightweight zero-dependency check script (`scripts/check-architecture.mjs`, ~80 lines, executed in `npm run lint` and CI) asserting:
    1. No `drizzle-orm` query calls (`db.select`, `db.insert`, `db.update`, `db.delete`, `db.execute`, `sql\``) outside `server/db/` (and `tests/`).
    2. No `process.env` reads outside `server/config.ts`, `agent/config.ts`, `vite.config.ts`, `scripts/`, and `tests/`.
    3. No `node:sqlite` imports anywhere in the repository (enabled in F4).
    4. No `src/` imports from `server/` (shared contracts come only from `shared/`).
    5. No `server/routes/` importing `server/db/schema/` directly (routes call services or `server/db/repositories/`).
  - Savings: Prevents architectural regression by coding agents automatically on every PR without maintaining heavy AST plugins.

#### 6. Centralization and Reusable Components
- **(a) Today**:
  - Backend: `server/types.ts` (525 lines), `server/validation.ts` (Zod schemas), `sendOk`/`sendErr` in `server/platform.ts:94-117`, `clampPagination` in `server/repository.ts:90-94`.
  - Frontend: `src/types.ts` (614 lines), `src/lib/api.ts` (146 lines), and shared UI primitives in `src/components/ui/`: `DataTable` + `FilterBar` + `TablePagination` (used in 17 files), `PageHeader` (19 files), `RightDrawer` (15 files), `StatusText` (18 files), `ErrorBoundary` (used in `src/App.tsx`), `ToastContext`.
- **(b) Missing / Duplicated**:
  - `server/types.ts` (525 lines) and `src/types.ts` (614 lines) duplicate nearly every domain interface (`Job`, `JobRun`, `AuditLog`, `Role`, `Secret`, `Webhook`, `RemoteAgent`, `PaginatedResult`, etc.).
  - Pagination parameter parsing (`page`, `pageSize`, `limit`) is re-implemented in `server/routes/jobsRunsRoutes.ts:143-145`, `server/routes/auditLogsRoutes.ts`, and `server/repository.ts:90-94`.
  - Frontend pages repeat 50 `useEffect` fetch blocks and 43 ad-hoc `loading`/`error` state triplets (`useState` + `try/catch` + toast/error banner) instead of reusable hooks.
  - 9 hand-rolled `fixed inset-0` modal overlays and inline form field markup contribute to oversized pages (`src/pages/JobsPage.tsx` 1,466 lines, `src/pages/SecurityPage.tsx` 1,370 lines, `src/components/CronScheduleEditor.tsx` 975 lines).
  - `src/components/BrandMark.tsx` and `src/components/ui/BrandLogo.tsx` split branding across two folders.
- **(c) Simplest Solution & Maintenance Savings**:
  - Create `shared/` (`shared/types.ts`, `shared/schemas.ts`, `shared/errorCatalog.ts`, `shared/constants.ts`) imported by both `server/` and `src/`; remove duplicate type definitions from `server/types.ts` and `src/types.ts`.
  - Centralize HTTP response and pagination helpers in `server/http/response.ts` and `server/http/pagination.ts`.
  - Add two minimal React hooks (`src/hooks/useApiQuery.ts`, `src/hooks/usePaginatedQuery.ts`) and three small UI primitives (`src/components/ui/FormField.tsx`, `src/components/ui/ConfirmDialog.tsx`, `src/components/ui/StateBanner.tsx` for empty/error states), reusing existing `DataTable`, `RightDrawer`, `PageHeader`, and `ErrorBoundary`.
  - Savings: Cuts ~500+ lines of duplicated types and ~40 repetitive fetch/loading/modal blocks; guarantees client and server stay type-synchronized on every API change.

#### 7. Dependency Hygiene and Workflow
- **(a) Today**: `.github/dependabot.yml` covers `npm`, `cargo`, `github-actions`, and `docker`. `.github/PULL_REQUEST_TEMPLATE.md`, `CONTRIBUTING.md`, and `AGENTS.md` exist. `package-lock.json` and `rust-runner/Cargo.lock` exist.
- **(b) Missing / Duplicated**:
  - No `Makefile` (`make dev`, `make prod`, etc. do not exist yet).
  - No `CHANGELOG.md`.
  - No `.nvmrc` / `.node-version` file.
  - No CI check enforcing Conventional Commits on PR titles/commits.
  - `package.json:31-49` places dev/build-only packages (`@types/archiver`, `@types/compression`, `@types/nodemailer`, `@types/pg`, `@types/ssh2-sftp-client`, `@tailwindcss/vite`, `@vitejs/plugin-react`, `vite`) in `"dependencies"` instead of `"devDependencies"`, bloating production installs (`npm ci --omit=dev`).
  - `Dockerfile` pins `rust:1.99-bookworm` and `node:26-bookworm-slim` (major/minor), while `docker-compose.highscale.yml` uses `postgres:16-alpine` (wrong major version — must become pinned `postgres:18.x-alpine` / `postgres:18-alpine`) and `nats:2.10-alpine`.
- **(c) Simplest Solution & Maintenance Savings**:
  - Add `.node-version` (`26`), `Makefile` (8 targets), `CHANGELOG.md` (Keep a Changelog format), and a 10-line Conventional Commits PR title check job in `ci.yml`.
  - Move `@types/*`, `vite`, `@vitejs/plugin-react`, and `@tailwindcss/vite` to `devDependencies` (verifying `scripts/package-release.mjs` still works when staging production deps).
  - Pin Docker base images to explicit versions (`postgres:18-alpine` or `18.x-alpine`, `nats:2.10-alpine`, `dxflrs/garage:v1.0.1`) so Dependabot updates them cleanly.
  - Keep `AGENTS.md` updated in every phase.
  - Savings: One predictable developer workflow across AI Studio, local machines, and CI; smaller production images with fewer `npm audit --omit=dev` false positives.

### 2.5 Additional Stability and Quality Issues Discovered

| # | Severity | File / Location | Concrete Issue |
|---|---|---|---|
| 1 | High | `server.ts:38` vs `server/platform.ts:204-205` | `server.ts:38` passes `createPlatform({ startScheduler: true })`, overriding `CRONFORGE_ROLE=api`. Every `cronforge-api` container in `docker-compose.highscale.yml` starts `CronScheduler` even when configured as API-only. |
| 2 | High | `docker-compose.highscale.yml:81-98` | `cronforge-api` declares both `ports: ["3000:3000"]` and `deploy.replicas: 2`; binding a fixed host port on 2 replicas causes port binding conflicts under `docker compose up`. |
| 3 | High | `server/sseTickets.ts:27`, `server/security.ts`, `server/executor.ts` | Multi-replica state held in process memory: `SseTicketStore` (`Map`), `ipRateLimiter` / `apiKeyRateLimiter` (`Map`, never calling `repository.incrementRateLimitBucket`), and `executor.activeRuns` concurrency locks. In a 2-replica API cluster, an SSE ticket issued by replica 1 fails with `401` if the EventSource connects to replica 2; `FORBID_OVERLAP` does not coordinate across replicas. |
| 4 | High | `server/resultDelivery.ts:652-653` | When Garage S3 is unconfigured, `run_artifacts` falls back to writing files to local disk (`./data/artifacts`), which breaks multi-replica downloads if replica 1 writes an artifact and replica 2 serves the download. |
| 5 | Medium | `server/platform.ts:331-347` | `/api/v1/health` is synchronous and always returns HTTP `200` `status: 'healthy'` without checking DB connectivity or migration status. |
| 6 | Medium | `server/db.ts:179-183` | `applyPendingPostgres()` is fire-and-forget (`void ... .catch(() => {})`), silently hiding failed PostgreSQL migrations at startup. |
| 7 | Medium | `tsconfig.json` | Missing `"strict": true` despite documentation claiming strict mode. |
| 8 | Medium | `package.json:31-49` | 8 build/type packages (`vite`, `@tailwindcss/vite`, `@vitejs/plugin-react`, 5 `@types/*`) sit in `dependencies` instead of `devDependencies`. |
| 9 | Medium | `tests/` (9 files, 4,283 lines, 51 tests passing) | No browser E2E test suite exists in the repository (zero Playwright/Cypress tests), and no automated tests cover `PostgresRepository` against a real PostgreSQL engine. |
| 10 | Medium | `server/platform.ts:211`, `server.ts:74-102` | Unknown `/api/*` paths return `HTTP 200 text/html` in dev (Vite SPA fallback) and `404 text/html` in prod instead of JSON `ApiResponseEnvelope`; `X-Powered-By: Express` header is exposed. |
| 11 | Low | Codebase size / hygiene | Several monolith files exceed 1,000 lines (`server/executor.ts` 1,771; `server/openapi.ts` 1,492; `src/pages/JobsPage.tsx` 1,466; `src/pages/SecurityPage.tsx` 1,370; `server/migrations.ts` 1,354; `server/resultDelivery.ts` 1,313; `server/nativeConnectors.ts` 1,099; `server/routes/jobsRunsRoutes.ts` 1,064). Two unreferenced images sit in `src/assets/images/` (`cronforge_hero_banner_*.jpg`, `cronforge_login_desktop_preview_*.jpg`). |
| 12 | Low | Node version gap | `package.json` requires `node >= 26`, CI runs Node `26`, while AI Studio currently runs Node `22.23.5` (emitting `EBADENGINE` warnings on `npm ci`). |

### 2.6 Already Strong Foundations (Preserve, Do Not Rewrite)

The plan builds directly on existing components that are already well-engineered and must not be replaced:
- Uniform `ApiResponseEnvelope` with `api_version`, `request_id`, `timestamp`, `success`, `data`, `meta`, and `error` (`server/platform.ts:94-117`).
- Single version source of truth in `package.json` (`server/version.ts`, Vite define, and tag consistency check in `.github/workflows/release.yml`).
- Release packaging and real-job smoke test pipeline (`scripts/package-release.mjs`, `scripts/smoke-test-release.mjs`, `.github/workflows/release.yml`).
- Cross-platform 3-OS CI matrix (`ubuntu-latest`, `macos-latest`, `windows-latest`) for `rust-runner` in `.github/workflows/ci.yml`.
- Node 26 LTS runtime target and up-to-date core dependencies (`express` 5.3, `react` 19, `zod` 4.6, `typescript` 7.0).

---

## 3. Phased Implementation Plan (F1 through F6)

Every phase merges to `main` in a working state (including `npm run dev` in AI Studio with zero external services), keeps all tests green, and updates documentation for whatever changed in that phase.

### Phase F1: Safety Net (Characterization Tests, Problem 3 Test, E2E)

**Goal**: Lock current external API contracts and UI flows before touching architecture or database code.

**Files touched**:
- Create `tests/characterization/api-contract.test.ts` and normalized golden snapshots under `tests/characterization/snapshots/*.json` (stripping volatile UUIDs, timestamps, request IDs, and hashes).
- Create `tests/problem3-split-brain.test.ts` reproducing the dual-instance split-brain (initially asserting the failure condition or marked as a regression spec upgraded in F4 to assert shared visibility).
- Create `tests/e2e/smoke.spec.ts` (minimal Playwright smoke covering login, dashboard, job creation/run, scheduler view, and audit verify) + optional CI job (not verified in AI Studio CI until pushed).
- Update `.github/workflows/ci.yml` to run characterization tests (included automatically in `npm test`) and the E2E smoke test.
- Update `AGENTS.md` and `docs-site/docs/*/operations/` if test commands expand.

**Ordered steps**:
1. Write deterministic normalizer for `ApiResponseEnvelope` (`request_id`, `timestamp`, UUIDs, ISO dates, `recordHash`, `durationMs`).
2. Add characterization tests covering all major read/write/error paths: `/api/v1/health`, auth login/me/logout/demo-login, jobs CRUD + versions + validation errors, scheduler state + preview, runs list + trigger + logs, DLQ list, secrets CRUD + redaction, roles/users RBAC + 403 enforcement, webhooks, API keys, audit list + verify, backups, agents enrollment, DAG/XCom, migrations status, high-scale status, OpenAPI JSON shape.
3. Add `tests/problem3-split-brain.test.ts` demonstrating that two `ControlPlaneDb` instances with separate SQLite files do not share jobs created via `POST /api/v1/jobs`, documenting the exact regression to be fixed in F4.
4. Add minimal Playwright smoke test (`tests/e2e/smoke.spec.ts`) and wire it into `ci.yml`. (Note: existing repo has no E2E tests today; this establishes the E2E baseline.)

**Tests proving nothing broke**:
- `npm test` (existing 51 tests + new characterization suite passing 100%).
- `npm run lint` and `npm run build`.
- Playwright E2E smoke against local `npm run dev` (and in CI on Ubuntu).

**Risks**:
- Flaky golden snapshots if non-deterministic fields (ordering, timestamps, random IDs) leak into snapshots. Mitigation: sort lists deterministically and normalize all dynamic fields with explicit placeholder tokens (`<UUID>`, `<ISO_TS>`, `<HASH>`).

**Completion criteria**:
- Golden snapshots committed under `tests/characterization/snapshots/`.
- Characterization suite passes consistently on 3 consecutive runs.
- Problem 3 is captured by an automated test.
- E2E smoke passes and runs in CI.

---

### Phase F2: Maintenance Scaffolding (Points 1 through 7)

**Goal**: Put single-maintainer guardrails in place before the large database migration so F3 and F4 are written directly against clean error handling, config, logging, lint, shared types, and architecture rules.

**Files touched**:
- Error handling: `shared/errorCatalog.ts`, `server/errors.ts`, `server/platform.ts` (Express 4-arg error middleware), `server.ts` & `agent/worker.ts` (`uncaughtException`/`unhandledRejection`), `src/i18n/translations.ts` (EN/IT error keys), `rust-runner/Cargo.toml` & `rust-runner/src/main.rs` (`RunnerError` enum; Rust changes **not verified in AI Studio** — must be verified in CI or local Rust toolchain).
- Config: `server/config.ts`, `agent/config.ts`, replace all 67 `process.env.*` accesses across 16 files, update `.env.example` and `scripts/sync-docs.ts` to derive env var docs from `server/config.ts`.
- Logging & health: `server/logger.ts` (`pino`), replace 27 `console.*` calls in `server/` and `agent/`, upgrade `/api/v1/health` in `server/platform.ts` to async real DB + migration checks.
- Lint/format/types: `biome.json`, `tsconfig.json` (`"strict": true`, `"noFallthroughCasesInSwitch": true`, `"noImplicitOverride": true`), `package.json` scripts (`format`, `lint`, `check:arch`), `.github/workflows/ci.yml` (Biome check, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, PR Conventional Commits check).
- Architecture rules: `scripts/check-architecture.mjs`.
- Shared contracts & UI primitives: `shared/types.ts`, `shared/schemas.ts`, `shared/constants.ts`, `server/http/response.ts`, `server/http/pagination.ts`, `src/hooks/useApiQuery.ts`, `src/hooks/usePaginatedQuery.ts`, `src/components/ui/FormField.tsx`, `src/components/ui/ConfirmDialog.tsx`, `src/components/ui/StateBanner.tsx`; slim down `server/types.ts` and `src/types.ts` to re-export `shared/`.
- Workflow/hygiene: `Makefile`, `.node-version`, `CHANGELOG.md`, `AGENTS.md`, `package.json` (move build/type deps to `devDependencies`).

**Ordered steps**:
1. Add `biome.json`, enable `"strict": true` in `tsconfig.json`, add `Makefile` and `.node-version`, format repository in one dedicated commit so subsequent diffs stay clean.
2. Add `shared/` (`types.ts`, `schemas.ts`, `errorCatalog.ts`, `constants.ts`) and migrate `server/types.ts` and `src/types.ts` to consume it.
3. Add `server/errors.ts`, Express error middleware, process error handlers, and EN/IT error catalog translations; replace raw `sendErr` and silent catch blocks incrementally without changing response JSON shapes (proven by F1 golden tests).
4. Add `server/config.ts` and `agent/config.ts` with Zod validation; migrate all 67 `process.env.*` reads; synchronize `.env.example` and `scripts/sync-docs.ts`.
5. Add `server/logger.ts` (`pino` with redaction) and upgrade `/api/v1/health` to check DB connectivity and migration state.
6. Add `scripts/check-architecture.mjs` (enforcing config/layer rules immediately, and enabling the SQL-outside-repository and no-`node:sqlite` rules once F4 completes) and wire into `make lint` and `ci.yml`.
7. Add UI hooks (`useApiQuery`, `usePaginatedQuery`) and shared UI primitives (`FormField`, `ConfirmDialog`, `StateBanner`), migrating high-duplication pages incrementally.
8. Add Rust error enum + `cargo fmt`/`clippy` CI gates and Conventional Commits check in `ci.yml`; initialize `CHANGELOG.md`.

**Tests proving nothing broke**:
- F1 characterization golden tests pass identically (response shapes and error codes unchanged).
- Unit tests for `server/config.ts` (invalid/missing env fails fast with clear message), `server/errors.ts` (HTTP mapping + EN/IT keys), `server/logger.ts` (secret redaction), and `scripts/check-architecture.mjs`.
- `make lint`, `make test`, `npm run build`, `npm run docs:build`.
- Rust (`cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`) verified in CI (**not verified in AI Studio**).

**Risks**:
- Moving `@types/*` and `vite` to `devDependencies` could break `scripts/package-release.mjs` if the staged release invokes TypeScript or Vite at runtime. Mitigation: audit `scripts/package-release.mjs` and `scripts/smoke-test-release.mjs` before moving each package (`tsx` stays in `dependencies` because `npm start` runs `tsx server.ts`).
- Replacing silent catch blocks may surface previously hidden runtime errors in tests. Mitigation: fix every surfaced error explicitly rather than re-suppressing it.

**Completion criteria**:
- `make lint` (Biome + `tsc --noEmit` strict + architecture check) passes with 0 warnings/errors.
- Zero `process.env` reads outside `config.ts` / `vite.config.ts` / `scripts/` / `tests/`.
- Zero `console.*` calls in `server/` and `agent/`.
- All F1 golden tests pass unchanged.

---

### Phase F3: Data Foundations (PostgreSQL 18, Drizzle Schema, Migrations, Least-Privilege Roles)

**Goal**: Build the complete PostgreSQL 18 + Drizzle foundation side-by-side without breaking the live SQLite path yet, so F4 can migrate domains one by one safely.

**Files touched**:
- Dependencies (`package.json` + `package-lock.json`): add `@electric-sql/pglite@0.5.17` (exact pin) and `drizzle-orm`, add `drizzle-kit` to `devDependencies` (`pg` is already installed).
- Schema (`server/db/schema/`): domain-organized Drizzle `pg-core` tables covering all 30 existing tables plus `sse_tickets` and `job_concurrency_locks` (to eliminate multi-replica in-memory state):
  - `server/db/schema/identity.ts`: `roles`, `users`, `sessions`, `api_keys`, `sse_tickets`
  - `server/db/schema/jobs.ts`: `jobs`, `job_versions`, `job_runs`, `job_run_logs`, `job_dlq`, `job_dependencies`, `workflow_xcom`, `job_concurrency_locks`
  - `server/db/schema/results.ts`: `run_results`, `run_artifacts`, `state_outbox_events`, `state_transition_rules`
  - `server/db/schema/security.ts`: `kms_keys`, `secrets_vault`, `audit_logs`, `audit_merkle_batches`, `backups`, `allowed_mounts`
  - `server/db/schema/operations.ts`: `webhooks`, `webhook_deliveries`, `remote_agents`, `agent_enrollment_tokens`, `agent_dispatch_queue`, `agent_release_manifests`, `cluster_leases`, `rate_limit_buckets`, `system_settings`
  - `server/db/schema/index.ts`: unified schema barrel + indexes (including the 3 v5 indexes previously missing from PG)
- Drizzle config & baseline migration: `drizzle.config.ts`, `server/db/migrations/0000_baseline.sql`, `server/db/migrations/0001_roles_and_grants.sql` (idempotent role/grant SQL for `cf_app` append-only audit protection), `server/db/migrations/meta/*`.
- Driver & migrator:
  - `server/db/client.ts`: driver factory selecting `drizzle-orm/pglite` (data dir from `config.db.pgliteDataDir`, default `./data/pg18`) when `DATABASE_URL` is absent, or `drizzle-orm/node-postgres` (`pg.Pool`) when `DATABASE_URL` is set. Exports unified `AppDb = PgDatabase<PgQueryResultHKT, typeof schema>` and `withAppTransaction(fn)` (which runs `SET LOCAL ROLE cf_app` on PGlite and executes directly on the least-privilege `DATABASE_URL` connection in server PostgreSQL).
  - `server/db/migrate.ts`: single migration runner invoked by `npm run db:migrate` (`package.json`) and optionally at boot when `MIGRATE_ON_START=true` (default `true` in dev/AI Studio and single-container Cloud Run; `false` in multi-replica production where `db:migrate` runs as a deploy job). Acquires `pg_advisory_lock` before running Drizzle migrations and records version + SHA-256 checksum + `execution_ms` in `schema_migrations` so existing migration integrity verification and `/api/v1/migrations/status` remain intact.
- Infrastructure: update `docker-compose.highscale.yml` to `postgres:18-alpine` with volume mounted at `/var/lib/postgresql` (PG 18 layout) and init script creating owner (`cronforge_migrator`) and least-privilege (`cf_app`) roles; add a `postgres:18-alpine` service container to `.github/workflows/ci.yml` for integration tests.
- Docs: update `docs-site/docs/*/operations/deployment-and-scaling.md` and `AGENTS.md`.

**Ordered steps**:
1. Define all 30+ tables and all indexes in `server/db/schema/*.ts` using `drizzle-orm/pg-core` (`timestamptz`, `jsonb` or `text` matching normalized contracts, proper foreign keys, partial unique index `idx_run_results_idempotency`).
2. Run `drizzle-kit generate` to produce the single baseline migration (`0000_baseline.sql`); add custom SQL migration `0001_roles_and_grants.sql` creating `cf_app` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`) with `REVOKE CREATE ON SCHEMA public FROM PUBLIC`, table-level `GRANT`s, and `SELECT, INSERT` ONLY on `audit_logs` and `audit_merkle_batches`.
3. Implement `server/db/migrate.ts` with `pg_advisory_lock`, Drizzle migrator execution, and `schema_migrations` checksum verification; wire `npm run db:migrate` and `MIGRATE_ON_START`.
4. Implement `server/db/client.ts` supporting PGlite (`0.5.17`) and `node-postgres` with `withAppTransaction()` enforcing `SET LOCAL ROLE cf_app` on PGlite, plus truthful `healthCheck()` returning PostgreSQL version, connectivity, and applied/pending migration counts.
5. Add PostgreSQL 18 integration test suite (`tests/db-foundations.test.ts`) verifying: `SHOW server_version` starts with `18.` (enforcing single-major parity across PGlite `0.5.17` and `postgres:18-alpine` so local and production never diverge to 16 or 19), idempotent `db:migrate` with advisory lock, checksum tamper detection, persistence across PGlite reopen, and `cf_app` enforcement (`INSERT`/`SELECT` allowed on `audit_logs` and `audit_merkle_batches`, `UPDATE`/`DELETE`/`DDL` rejected by PostgreSQL).
6. Run `tests/db-foundations.test.ts` against PGlite locally and against `postgres:18-alpine` in CI (`DATABASE_URL`).

**Tests proving nothing broke**:
- All F1 + existing 51 tests still pass on the existing runtime path.
- `tests/db-foundations.test.ts` passes on PGlite 0.5.17 (local/AI Studio) AND on `postgres:18-alpine` (CI).
- `make lint`, `npm run build`, `npm run docs:build`.

**Risks**:
- Managed PostgreSQL services (such as Cloud SQL) restrict `CREATE ROLE ... SUPERUSER` or `REVOKE ON SCHEMA public` unless executed by the instance admin user. Mitigation: keep role creation in an optional/idempotent bootstrap script (`scripts/db-init-roles.sql`) separate from schema DDL, while `0001_grants.sql` runs `GRANT`/`REVOKE` idempotently when `cf_app` exists.
- PGlite cold-init RSS (~557 MB delta / 730 MB total) could OOM parallel `node --test` processes. Mitigation: create a shared test harness helper (`tests/helpers/testDb.ts`) that reuses one PGlite instance per worker process and isolates test cases via `TRUNCATE ... CASCADE` or per-test schema.

**Completion criteria**:
- All 30+ tables defined once in `server/db/schema/`.
- `npm run db:migrate` succeeds cleanly on both PGlite 18.7 and `postgres:18-alpine`.
- Automated test proves `cf_app` cannot `UPDATE`/`DELETE` `audit_logs` or `audit_merkle_batches` or alter schema.
- `/api/v1/health` reports true DB + migration status.

---

### Phase F4: Data Access Migration and SQLite Removal

**Goal**: Move all 293 direct SQLite calls across the 22 application files into typed async repositories under `server/db/repositories/`, remove `node:sqlite`, `SqliteRepository`, `server/pgAdapter.ts`, and `server/migrations.ts`, and make the Problem 3 test pass.

**Files touched**:
- Create domain repositories in `server/db/repositories/`:
  1. `settingsRepository.ts` (`system_settings`, `allowed_mounts`)
  2. `clusterRepository.ts` (`cluster_leases`, `rate_limit_buckets`, `job_concurrency_locks`)
  3. `webhooksRepository.ts` (`webhooks`, `webhook_deliveries`)
  4. `agentsRepository.ts` (`remote_agents`, `agent_enrollment_tokens`, `agent_dispatch_queue`, `agent_release_manifests`)
  5. `resultsRepository.ts` (`run_results`, `run_artifacts`, `state_outbox_events`, `state_transition_rules`)
  6. `jobsRepository.ts` (`jobs`, `job_versions`, `job_runs`, `job_run_logs`, `job_dlq`, `job_dependencies`, `workflow_xcom`)
  7. `auditRepository.ts` (`audit_logs`, `audit_merkle_batches`, `backups`)
  8. `securityRepository.ts` (`roles`, `users`, `sessions`, `api_keys`, `sse_tickets`, `kms_keys`, `secrets_vault`)
  9. `index.ts` (repository container wired to `AppDb`)
- Refactor services and routes to `async/await` against `server/db/repositories/` (replacing every `store.db.prepare` / `store.db.exec` / `runInImmediateTransaction`).
- Replace `createPlatform()` synchronous boot with `await createPlatform()` in `server.ts`, `tests/`, and `scripts/sync-docs.ts`.
- Move `SseTicketStore`, `ipRateLimiter`/`apiKeyRateLimiter`, and active concurrency locks to PostgreSQL-backed repositories (with clean atomic SQL `DELETE ... RETURNING` for single-use SSE tickets and `INSERT ... ON CONFLICT DO UPDATE` for rate-limit buckets and locks).
- Require Garage S3 (or DB-backed artifact bytes within size cap) when running in multi-replica mode so no state relies on local container disk (`server/resultDelivery.ts:652`).
- Delete legacy files: `server/migrations.ts`, `server/pgAdapter.ts`, `server/repository.ts`, and SQLite code in `server/db.ts`.
- Enable strict SQL-outside-repositories and zero-`node:sqlite` rules in `scripts/check-architecture.mjs`.

**Ordered steps (least coupled -> most coupled)**:
1. **Batch 1 (Settings, Cluster, Rate Limits, Metrics, Retention)**: migrate `server/clusterLeader.ts`, `server/retention.ts`, `server/metrics.ts`, `server/routes/highScaleRoutes.ts`, `server/routes/migrationsTelemetry.ts`, and `server/security.ts` rate limiters.
2. **Batch 2 (Webhooks, Backups, Fleet Updates, Agents)**: migrate `server/webhooks.ts`, `server/backups.ts`, `server/routes/fleetUpdates.ts`, `server/agentTransport.ts`, `server/routes/agentProtocolRoutes.ts`.
3. **Batch 3 (DAG, XCom, Async Results, Outbox, Artifacts)**: migrate `server/dag.ts`, `server/xcom.ts`, `server/resultDelivery.ts`, `server/routes/asyncConnectorsDag.ts`.
4. **Batch 4 (Jobs, Runs, LogBatcher, Scheduler, Executor)**: migrate `server/logBatcher.ts`, `server/scheduler.ts`, `server/executor.ts`, `server/routes/jobsRunsRoutes.ts` (preserving `FOR UPDATE SKIP LOCKED` in `claimDueJobsWindow` and atomic `next_run_at` updates inside the same transaction!).
5. **Batch 5 (Audit, Merkle, KMS, Secrets)**: migrate `server/merkleAudit.ts`, `server/routes/auditLogsRoutes.ts`, `server/kms.ts`, `server/routes/secretsWebhooksKeys.ts` (ensuring `appendAudit` uses serializable/advisory-locked hash chaining on `audit_logs` under `cf_app` with `INSERT`/`SELECT` only).
6. **Batch 6 (Identity, Auth, Sessions, API Keys, SSE Tickets, Seed)**: migrate `server/platform.ts`, `server/sseTickets.ts`, `server/routes/securityAdminRoutes.ts`, `server/seedCatalog.ts` + `server/db/seed.ts`.
7. **Batch 7 (Cutover & Cleanup)**: delete `node:sqlite` usage, `server/migrations.ts`, `server/pgAdapter.ts`, `server/repository.ts`; turn on `check-architecture.mjs` SQL/SQLite guards; flip `tests/problem3-split-brain.test.ts` to assert two independent `createPlatform()` instances sharing one PostgreSQL 18 database see each other's jobs, runs, sessions, SSE tickets, and audit entries immediately.

**Tests proving nothing broke**:
- All F1 golden characterization snapshots pass **with zero diff** on both PGlite 18.7 and `postgres:18-alpine`.
- All 51 existing tests + new repository tests pass on PGlite 18.7 (AI Studio & local) AND `postgres:18-alpine` (CI).
- `tests/problem3-split-brain.test.ts` passes (API replica + scheduler share state 100%).
- `npm run dev` boots cleanly in AI Studio with no `DATABASE_URL`, persists data in `./data/pg18`, and survives restart.
- `scripts/check-architecture.mjs` confirms 0 `node:sqlite` imports and 0 SQL statements outside `server/db/`.

**Risks**:
- Synchronous-to-async refactor of `ControlPlaneDb` methods (`getSetting`, `appendAudit`, `authenticate`, `executor.triggerJob`, `seedDefaults`) ripples through all route handlers and tests. Mitigation: migrate in the 6 vertical batches above, keeping each batch small and green; convert Express 5 routes cleanly (`async (req, res)` is natively error-safe in Express 5 once F2 error middleware is installed).
- Hash-chained `audit_logs` concurrency under PostgreSQL: two concurrent `appendAudit()` calls reading `MAX(id)` could race on `prev_hash` without locking. Mitigation: take a transaction-scoped advisory lock (`pg_advisory_xact_lock`) inside `auditRepository.append()` before reading the tail `record_hash` and inserting.
- Backup/restore (`server/backups.ts`) previously dumped SQLite rows directly; under `cf_app`, restore cannot truncate `audit_logs`. Mitigation: document clearly that backups export/restore configuration & operational tables (`jobs`, `roles`, `users`, `secrets_vault`, `webhooks`, `system_settings`) while `audit_logs` remain append-only and record a `BACKUP_RESTORED` audit entry.

**Completion criteria**:
- Zero `node:sqlite` references anywhere in `server/`, `src/`, `agent/`, or `tests/`.
- Zero direct SQL outside `server/db/`.
- All F1 golden tests, Problem 3 test, existing test suites, and E2E smoke pass on PGlite 18.7 and PostgreSQL 18 (CI).

---

### Phase F5: Residual Quality Fixes

**Goal**: Resolve every remaining stability, operational, and maintainability issue uncovered in Section 2.5.

**Files touched**:
- `server.ts:38`: stop passing `{ startScheduler: true }` unconditionally; let `createPlatform()` honor `config.role` (`all` or `scheduler` starts scheduler; `api` does not).
- `docker-compose.highscale.yml`: fix the `cronforge-api` port conflict (remove fixed `3000:3000` from the 2-replica service and front it with a lightweight Caddy/Nginx reverse proxy container exposing `3000`, or clearly document single-port load balancer config), remove `postgres:16-alpine` references, add dedicated `migrate` one-shot init service running `npm run db:migrate` with owner credentials before `cronforge-api` and `cronforge-scheduler` start with `cf_app` credentials.
- Decompose oversized monolith files into focused modules without altering behavior:
  - `server/executor.ts` (1,771 lines) -> split runner dispatch (`nodeRunner.ts`, `rustRunner.ts`, `containerRunner.ts`) from run lifecycle orchestration.
  - `server/routes/jobsRunsRoutes.ts` (1,064 lines) -> split into `jobsRoutes.ts` and `runsDlqRoutes.ts`.
  - `src/pages/JobsPage.tsx` (1,466 lines) -> extract `JobFormDrawer.tsx`, `JobVersionsDrawer.tsx`, `JobTemplatesPicker.tsx`.
  - `src/pages/SecurityPage.tsx` (1,370 lines) -> extract remaining inline tabs into `src/components/security/`.
- Remove orphaned assets: delete unused `src/assets/images/cronforge_hero_banner_*.jpg` and `src/assets/images/cronforge_login_desktop_preview_*.jpg`.
- Eliminate remaining silent `catch {}` blocks (replace with structured `logger.warn`/`logger.debug` or explicit rethrow).
- Re-check `scripts/package-release.mjs` and `scripts/smoke-test-release.mjs` with PGlite bundled and trimmed `dependencies`.

**Ordered steps**:
1. Fix `server.ts:38` role-respecting scheduler boot and add a unit test asserting `CRONFORGE_ROLE=api` does not start `CronScheduler`.
2. Update `docker-compose.highscale.yml` for PostgreSQL 18 + one-shot `migrate` service + reverse proxy in front of `cronforge-api` replicas; validate syntax with `docker compose -f docker-compose.highscale.yml config -q` (Docker runtime **not verified in AI Studio**).
3. Split the 4 oversized files listed above while keeping all imports, routes, and UI behavior identical.
4. Remove unused image files and audit all remaining `catch` blocks.
5. Verify release packaging and smoke test script.

**Tests proving nothing broke**:
- New test verifying `CRONFORGE_ROLE=api` never starts scheduler timers while `CRONFORGE_ROLE=scheduler` does.
- All F1 golden tests, full `npm test`, `make lint`, `npm run build`, E2E smoke.
- `docker compose config -q` and release smoke test in CI (**not verified in AI Studio**).

**Risks**:
- Refactoring `JobsPage.tsx` and `SecurityPage.tsx` could subtly break form state or translations. Mitigation: run E2E smoke and TypeScript strict check after each extracted component.

**Completion criteria**:
- No file in `server/` or `src/` exceeds ~800 lines except generated/data catalogs (`openapi.ts`, `translations.ts`).
- `CRONFORGE_ROLE=api` verified not to run scheduler ticks.
- `docker-compose.highscale.yml` passes `docker compose config -q` and starts cleanly with PostgreSQL 18 + separate `cf_app` role (verified in CI/local Docker).

---

### Phase F6: Documentation and 1.0.0 Release Readiness

**Goal**: Align every public and internal document with the single-dialect PostgreSQL 18 architecture and prepare a clean, auditable 1.0.0 release.

**Files touched**:
- `README.md` and `README.it.md` (replace SQLite/PostgreSQL 16 HA references with PostgreSQL 18 everywhere: embedded PGlite 18.7 locally, PostgreSQL 18 server in production; update storage badge SVG `docs-site/assets/badges/storage.svg` to `PostgreSQL 18 · PGlite`).
- `docs-site/docs/en/` and `docs-site/docs/it/` (architecture, deployment/scaling, security/audit role separation, env vars regenerated via `npm run docs:sync`, portal rebuilt via `npm run docs:build`).
- `AGENTS.md` and `CONTRIBUTING.md` (updated commands including `make`, `db:migrate`, PGlite `./data/pg18`, Biome, architecture rules).
- Architecture Decision Records under `docs/adr/`:
  - `docs/adr/0001-single-dialect-postgresql-18-with-pglite.md`
  - `docs/adr/0002-drizzle-orm-and-single-migration-pipeline.md`
  - `docs/adr/0003-least-privilege-roles-and-append-only-audit.md`
- `CHANGELOG.md` (complete `1.0.0` release notes).
- Refresh `docs/assets/showcase.png` if any UI copy changed (keeping exact path and 1920x1200 PNG format per `AGENTS.md`).

**Ordered steps**:
1. Write the 3 concise ADRs under `docs/adr/`.
2. Update `README.md`, `README.it.md`, `AGENTS.md`, `CONTRIBUTING.md`, and bilingual `docs-site/` narrative pages; update `docs-site/assets/badges/storage.svg`.
3. Run `npm run docs:sync` and `npm run docs:build` to regenerate OpenAPI, env vars, RBAC matrix, and migration tables automatically from code.
4. Finalize `CHANGELOG.md` for `1.0.0`.
5. Run complete pre-release verification matrix: `make lint`, `make test`, `npm run build`, `npm run docs:build`, `npm audit --omit=dev --audit-level=high`, and verify CI + Docs + Release workflows on GitHub (Rust, Docker, and release tag workflow **not verified in AI Studio**).

**Tests proving nothing broke**:
- `npm run docs:build` produces 0 warnings/errors on both EN and IT portals.
- Full CI green (`repo-hygiene`, `control-plane`, `rust-runner-matrix`, `e2e`, `docs-pages`).

**Risks**:
- Documentation drift between EN and IT files. Mitigation: update EN and IT pairs in the same commit and run `npm run docs:sync` before committing.

**Completion criteria**:
- Zero stale mentions of SQLite or PostgreSQL 16 in README, docs-site, `AGENTS.md`, or Docker Compose.
- ADRs and `CHANGELOG.md` committed.
- All CI checks green on `main`, ready for `v1.0.0` tag.

---

## 4. Planned `Makefile` Targets

All targets are thin wrappers over standard project commands so humans, CI, and coding agents invoke the exact same entry points.

| Target | Command / Behavior |
|---|---|
| `make dev` | Starts CronForge in development mode (`MIGRATE_ON_START=true npm run dev`): boots Express + Vite middleware on port `3000`, uses embedded PGlite 18.7 in `./data/pg18` when `DATABASE_URL` is unset (zero external services required, identical in AI Studio and local machines). |
| `make prod` | Starts the production Docker Compose stack (`docker compose -f docker-compose.highscale.yml up -d --build`): brings up PostgreSQL 18, runs the one-shot `migrate` service with owner role, and starts `cronforge-api`, `cronforge-scheduler`, NATS JetStream, Garage S3, and reverse proxy. (**Docker runtime not verified in AI Studio.**) |
| `make stop` | Stops the Docker Compose stack cleanly (`docker compose -f docker-compose.highscale.yml down`, preserving named volumes). |
| `make test` | Runs the full automated test suite (`npm test` covering unit, integration, security regression, characterization golden tests, and Problem 3 multi-instance test; runs against PGlite by default or PostgreSQL 18 when `DATABASE_URL` is set). |
| `make lint` | Runs all static checks in order: Biome lint + format check (`npx biome check .`), strict TypeScript typecheck (`npx tsc --noEmit`), architecture boundary check (`node scripts/check-architecture.mjs`), and when `cargo` is installed: `cargo fmt --check` + `cargo clippy --all-targets -- -D warnings` inside `rust-runner/`. |
| `make format` | Auto-formats TypeScript/TSX/JSON via `npx biome check --write .` and, when `cargo` is installed, formats Rust via `cargo fmt` inside `rust-runner/`. |
| `make migrate` | Runs `npm run db:migrate` (`tsx server/db/migrate.ts`): acquires `pg_advisory_lock`, applies pending Drizzle SQL migrations using `MIGRATION_DATABASE_URL` (or `DATABASE_URL` / PGlite `./data/pg18`), verifies `schema_migrations` checksums, and exits non-zero on failure. |
| `make db-reset` | Development-only reset (refuses to run if `NODE_ENV=production`): deletes `./data/pg18` (or drops and recreates `public` schema on local dev `DATABASE_URL`), runs `make migrate`, and re-seeds the default demo catalog. |

---

## 5. Open Risks and Questions for the Maintainer

### 5.1 Open Technical Risks

1. **PGlite Memory Footprint in Tests and Low-RAM Containers**: Cold PGlite 0.5.17 initialization consumed `730 MB` RSS (`+557 MB` delta; warm reopen `381 MB` RSS / `+215 MB` delta) and `39 MB` on disk per data directory. Running 9 test files in parallel with separate PGlite instances could exhaust container RAM. Mitigation: share a single PGlite instance per test worker or run DB tests with `--test-concurrency=1` and fast table truncation between cases.
2. **PGlite Version Pin vs Future Security Patches**: Pinning `@electric-sql/pglite` to `0.5.17` locks PostgreSQL to `18.7` while `0.6.x` moved to PostgreSQL `19.0`. Dependabot must be configured to ignore minor/major bumps of `@electric-sql/pglite` above `0.5.x` until the whole stack (Docker, Cloud SQL, CI) intentionally upgrades to PostgreSQL 19.
3. **Node 22 in AI Studio vs Node 26 Target**: `package.json` declares `node >= 26` and CI runs Node `26`, whereas AI Studio runs Node `22.23.5`. All spikes passed on Node `22.23.5` (and removing `node:sqlite` actually removes an experimental Node 22/26 API dependency), but any Node 26-only runtime API introduced during F2-F5 would break AI Studio preview. Mitigation: avoid Node 26-only APIs or add a Node 22 compatibility check if AI Studio preview must remain supported.
4. **Managed PostgreSQL Role Provisioning**: Cloud SQL and similar managed PostgreSQL services do not grant `SUPERUSER` to the default admin user, and `REVOKE CREATE ON SCHEMA public` / `CREATE ROLE` semantics can differ slightly across providers. Role creation scripts must be tested on a real PostgreSQL 18 server and documented clearly for Cloud SQL (`cloudsqlsuperuser`).
5. **Unverified Components in AI Studio**: `rust-runner` (Rust 1.85+/1.99), `agent/worker.ts` against live NATS/HTTPS, `Dockerfile` / `docker-compose.highscale.yml`, and GitHub Actions workflows could not be executed in this sandbox and must be verified locally or in CI during F2-F5.
6. **Audit Hash Chain Throughput Under PostgreSQL**: Serializing `appendAudit()` with `pg_advisory_xact_lock` preserves strict linear SHA-256 chain integrity across replicas, which caps peak audit writes per second to single-writer transaction speed (well above CronForge's operational audit rate, since high-volume job logs go to `job_run_logs` via `RunLogBatcher`, not `audit_logs`).

### 5.2 Questions for the Maintainer Before Starting F1

1. **Baseline Migration and Existing Data**: Can we confirm there are zero existing CronForge installations with production SQLite or PostgreSQL data that need an automated upgrade path from `v1`-`v6`, so replacing `server/migrations.ts` with a single Drizzle baseline migration (`0000_baseline.sql`) is safe?
2. **Makefile vs npm Scripts Only**: The initial brief requested `Makefile` targets (`make dev`, `make prod`, `make stop`, `make test`, `make lint`, `make format`, `make migrate`, `make db-reset`), whereas the secondary review recommends omitting `Makefile` and using only `package.json` scripts + `AGENTS.md` to avoid command duplication for a solo maintainer. Which option do you want?
3. **Phase Ordering (Scaffolding-First vs Data-First)**: Do you prefer keeping `F1 -> F2 (Scaffolding) -> F3/F4 (PG 18 Data) -> F5 -> F6` (so all new Drizzle repositories and migrations are written directly with `config.ts`, `AppError`, `pino`, and Biome from day one without touching them twice), or moving `F3/F4` ahead of `F2` to unblock PostgreSQL 18 HA earlier?
4. **Artifacts Storage in Multi-Replica Production**: When running multiple `cronforge-api` replicas without Garage S3 configured, should `run_artifacts` store small artifacts (for example up to 2 MB) in a PostgreSQL `bytea` column, or should multi-replica mode strictly require Garage/S3 (`GARAGE_S3_ENDPOINT`) and fail fast if unset?
5. **HA Reverse Proxy**: To fix the `cronforge-api` `replicas: 2` + `ports: 3000:3000` conflict in `docker-compose.highscale.yml`, do you prefer adding a minimal `caddy` or `nginx` reverse proxy container in `docker-compose.highscale.yml`, or running `cronforge-api` with `replicas: 1` by default and documenting external load-balancer scaling?
6. **Node Version Floor**: Since AI Studio runs Node `22.23.5` while CI and Docker run Node `26`, should `package.json` keep `"engines": { "node": ">=26" }` (accepting `EBADENGINE` warnings in AI Studio) or relax to `">=22"` while keeping `.node-version` and CI/Docker on `26`?
7. **GitHub Actions E2E Budget**: Are you comfortable adding a headless Chromium Playwright smoke job (~1-2 minutes) to `ci.yml` on every PR, or should E2E run only on pushes to `main` and release tags?
