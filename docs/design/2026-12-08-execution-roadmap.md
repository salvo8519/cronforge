# CronForge 1.0.0 Execution Roadmap (PR-by-PR Delivery Plan)

Date: 2026-12-08
Parent design document: `docs/design/2026-12-08-quality-and-stability-plan.md`
Status: Ready for execution upon maintainer sign-off on Section 1 defaults

---

## 1. Execution Strategy and Proposed Defaults

This roadmap breaks the architectural plan in `docs/design/2026-12-08-quality-and-stability-plan.md` into **14 small, sequential Pull Requests**. Every PR follows `AGENTS.md` rules (`one issue, one branch, one pull request`, Conventional Commits, bilingual docs parity where applicable) and leaves `main` green and bootable in AI Studio via `npm run dev` with zero external services.

### Recommended Order Rationale (Hybrid Scaffolding-First)
Backend guardrails (Biome, strict TypeScript, Zod config, Pino logger, typed `AppError`, `/api/*` JSON 404, architecture checks) land in **PR-03 and PR-04** immediately after the safety net (**PR-01 and PR-02**), before writing the PostgreSQL 18 schema and 9 repositories (**PR-05 through PR-09**). This avoids writing new Drizzle code twice while keeping UI refactoring and monolith splits (**PR-11 and PR-12**) deferred until after PostgreSQL 18 and HA are proven working (**PR-10**).

### Proposed Defaults for Open Maintainer Decisions (Override Any Before PR-01)

| # | Decision | Proposed Default | Alternative |
|---|---|---|---|
| D1 | Baseline migration vs legacy upgrade | Single Drizzle baseline (`0000_baseline.sql`) — assumes no existing production data to preserve | Keep legacy upgrade bridge |
| D2 | Command runner (`Makefile` vs npm scripts) | `package.json` scripts + `AGENTS.md` only (zero duplicated commands) | Add thin 8-target `Makefile` in PR-03 |
| D3 | Multi-replica artifacts without Garage S3 | Store small artifacts (<= 2 MB) in PostgreSQL `bytea`; fail fast above 2 MB unless Garage S3 is configured | Require Garage S3 strictly whenever `CRONFORGE_ROLE != all` |
| D4 | HA API replicas port conflict | Add minimal `caddy:2-alpine` reverse proxy on port `3000` in `docker-compose.highscale.yml` fronting `cronforge-api` (`replicas: 2`, no host port) | Set `replicas: 1` by default and document external LB |
| D5 | Node version floor | Keep `.node-version` = `26` and CI/Docker on Node `26`; relax `package.json` `engines.node` to `">=22"` so AI Studio (`v22.23.5`) runs without `EBADENGINE` warnings | Keep `">=26"` and ignore warnings in AI Studio |
| D6 | Playwright E2E CI trigger | Run single Playwright smoke scenario on every PR to `main` (~60-90s) | Run on push to `main` and release tags only |
| D7 | PostgreSQL major version (locked) | **PostgreSQL 18 everywhere**: `@electric-sql/pglite@0.5.17` (`18.7`), `postgres:18-alpine`, Cloud SQL PG 18, CI `postgres:18-alpine`, asserted via `SHOW server_version` (`18.*`) | None (decided) |

---

## 2. PR-by-PR Execution Sequence

Legend for verification environment:
- **AI Studio**: Can be executed and verified directly inside this workspace.
- **Local / CI**: Requires Docker Engine, Rust toolchain, or GitHub Actions (`not verified in AI Studio`).

| PR | Phase | Branch & Conventional Commit Title | Primary Goal | Depends On | Verification Environment |
|---|---|---|---|---|---|
| PR-01 | F1 | `test/f1-api-characterization` — `test(api): add normalized golden characterization suite and split-brain repro` | Lock current API JSON contracts + prove Problem 3 fails today | None | AI Studio + CI |
| PR-02 | F1 | `test/f1-playwright-smoke` — `test(e2e): add Playwright smoke flow and CI job` | Automated browser smoke (login, create job, run, read log, verify audit) | PR-01 | AI Studio (local Chromium) + CI |
| PR-03 | F2 | `chore/f2-lint-strict-ci` — `chore(lint): add Biome, enable strict TS, Rust fmt/clippy and commit checks` | One-tool formatting/linting, real `strict: true`, Dependabot pin guard for PGlite | PR-02 | AI Studio + CI (Rust) |
| PR-04 | F2 | `feat/f2-config-errors-logging` — `feat(core): centralize Zod config, AppError, Pino logger and /api 404 JSON` | Single config module, global Express 5 error & 404 JSON handlers, Pino redaction, arch script | PR-03 | AI Studio + CI |
| PR-05 | F3 | `feat/f3-pg18-drizzle-foundation` — `feat(db): add PostgreSQL 18 Drizzle schema, baseline migration and cf_app roles` | Single PG 18 schema (30+ tables), `db:migrate` with advisory lock, `cf_app` append-only audit, PGlite 0.5.17 + `pg`, truthful `/api/v1/health`, CI `postgres:18-alpine` | PR-04 | AI Studio (PGlite 18.7) + CI (PG 18) |
| PR-06 | F4 | `refactor/f4-repos-ops-fleet` — `refactor(db): migrate settings, cluster, webhooks, backups and agents to PG repositories` | Batch A (least coupled domains) onto Drizzle repositories | PR-05 | AI Studio + CI (PG 18) |
| PR-07 | F4 | `refactor/f4-repos-dag-results` — `refactor(db): migrate DAG, XCom, async results, outbox and artifacts to PG repositories` | Batch B onto Drizzle repositories + eliminate local disk artifact dependency | PR-06 | AI Studio + CI (PG 18) |
| PR-08 | F4 | `refactor/f4-repos-jobs-scheduler` — `refactor(db): migrate jobs, runs, scheduler and executor to PG repositories` | Batch C onto Drizzle repositories + fix `server.ts:38` `CRONFORGE_ROLE=api` scheduler bug | PR-07 | AI Studio + CI (PG 18) |
| PR-09 | F4 | `refactor/f4-repos-security-cutover` — `refactor(db): migrate audit, KMS, sessions to PG and remove node:sqlite` | Batch D (audit, KMS, secrets, identity, SSE tickets, seed), delete SQLite + legacy adapters, flip Problem 3 test GREEN | PR-08 | AI Studio + CI (PG 18) |
| PR-10 | F5 | `fix/f5-ha-compose-pg18` — `fix(docker): upgrade HA stack to PostgreSQL 18, migrate job and reverse proxy` | Fix `docker-compose.highscale.yml` (`postgres:18-alpine`, `/var/lib/postgresql`, `migrate` init, reverse proxy, `cf_app`), test real HA stack | PR-09 | Local / CI (Docker Compose) |
| PR-11 | F5 | `refactor/f5-shared-contracts-hygiene` — `refactor(core): unify shared types, clean deps, eliminate silent catches and Rust RunnerError` | `shared/` types & schemas, move build/type deps to `devDependencies`, resolve all 113 silent catches, Rust `RunnerError` | PR-09 | AI Studio + CI (Rust) |
| PR-12 | F5 | `refactor/f5-modularize-ui-server` — `refactor(ui): add shared query hooks and split oversized server and UI modules` | `useApiQuery`/`usePaginatedQuery`, `FormField`/`ConfirmDialog`/`StateBanner`, split `executor.ts`, `jobsRunsRoutes.ts`, `JobsPage.tsx`, `SecurityPage.tsx`, remove unused images | PR-11 | AI Studio + CI (E2E) |
| PR-13 | F6 | `docs/f6-pg18-adrs-changelog` — `docs: align README, bilingual docs portal, AGENTS.md, ADRs and CHANGELOG for 1.0.0` | 3 ADRs, EN+IT README & docs-site, updated storage badge, `npm run docs:sync && docs:build`, `CHANGELOG.md` | PR-10, PR-12 | AI Studio + CI (Docs Pages) |
| PR-14 | F6 | `chore/f6-release-1.0.0-gate` — `chore(release): verify full 1.0.0 pre-release matrix` | Full CI + PG 18 + Docker HA + 3-OS Rust + release smoke test verification prior to tagging `v1.0.0` | PR-13 | Local / CI (All) |

---

## 3. Detailed PR Specifications and Exit Gates

### PR-01: API Characterization Golden Suite and Split-Brain Reproduction (F1)
- **Scope**:
  - Create `tests/characterization/normalizer.ts` and `tests/characterization/api-contract.test.ts` + committed JSON snapshots under `tests/characterization/snapshots/`.
  - Cover: `/api/v1/health`, `/api/v1/auth/{login,demo-login,me,logout}`, `/api/v1/jobs` (list, create, update, versions, invalid cron 400), `/api/v1/scheduler/state`, `/api/v1/runs` (list, trigger, logs), `/api/v1/dlq`, `/api/v1/secrets` (CRUD + redaction), `/api/v1/roles` & `/api/v1/users` (RBAC 403), `/api/v1/webhooks`, `/api/v1/api-keys`, `/api/v1/audit` + verify, `/api/v1/backups`, `/api/v1/agents`, `/api/v1/dag`, `/api/v1/migrations/status`, `/api/v1/openapi.json`.
  - Create `tests/problem3-split-brain.test.ts`: documents the two-store split-brain (two `ControlPlaneDb` instances simulating `cronforge-api` + `cronforge-scheduler`) so PR-09 converts it to a strict pass assertion against shared PostgreSQL 18.
- **Exit gate**: `npm test` passes 3 consecutive times with 0 snapshot diffs; `npm run lint` and `npm run build` pass.

### PR-02: Playwright E2E Smoke Flow (F1)
- **Scope**:
  - Add `@playwright/test` (`devDependency`) and one minimal deterministic spec `tests/e2e/smoke.spec.ts`: demo-login as Admin -> verify Dashboard KPIs -> create a bash job -> trigger manual run -> open live log drawer and assert stdout -> verify Audit integrity banner.
  - Add `e2e-smoke` job to `.github/workflows/ci.yml`.
- **Exit gate**: E2E smoke passes locally against `npm run dev` and passes in CI on Ubuntu.

### PR-03: Biome, Strict TypeScript, Rust Lint Gates, and Workflow Hygiene (F2)
- **Scope**:
  - Add `@biomejs/biome` + `biome.json` (tabs/spaces matching current style, zero rule churn); run one formatting pass in a dedicated commit.
  - Enable `"strict": true`, `"noFallthroughCasesInSwitch": true`, `"noImplicitOverride": true` in `tsconfig.json`.
  - Add `.node-version` (`26`), optional `engines.node` update (per D5), and Dependabot rule pinning `@electric-sql/pglite` to `0.5.x` (`ignore: [{ dependency-name: "@electric-sql/pglite", update-types: ["version-update:semver-minor", "version-update:semver-major"] }]`) so automated PRs never jump to PG 19 accidentally.
  - Add `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings` to `ci.yml` (`rust-runner-matrix`), plus a PR title Conventional Commits check job.
  - Add `npm run format` and expand `npm run lint` to run Biome + `tsc --noEmit` (plus `Makefile` only if D2 overrides default).
- **Exit gate**: `npm run lint`, `npm test`, `npm run build` green; Rust `fmt`/`clippy` verified in CI.

### PR-04: Centralized Config, Typed Errors, Structured Logging, and Architecture Check (F2)
- **Scope**:
  - Add `shared/errorCatalog.ts` (all 57 error codes mapped to HTTP status and EN/IT keys) + bilingual keys in `src/i18n/translations.ts`.
  - Add `server/errors.ts` (`AppError` + domain subclasses), register `/api/*` JSON 404 handler, Express 4-arg error middleware, and `app.disable('x-powered-by')` in `server/platform.ts`; add `uncaughtException`/`unhandledRejection` handlers in `server.ts` and `agent/worker.ts`.
  - Add `server/config.ts` and `agent/config.ts` (Zod-validated at startup, fail fast on invalid config); replace all 67 `process.env.*` accesses; sync `.env.example` and `scripts/sync-docs.ts` from the schema.
  - Add `pino` (`server/logger.ts`) with automatic secret redaction and child loggers (`requestId`, `traceId`, `runId`, `jobId`); replace all 27 `console.*` calls in `server/` and `agent/`.
  - Add `scripts/check-architecture.mjs` (enforcing `process.env` isolation and `src/ -> server/` isolation immediately; SQL/SQLite checks prepared as a flag enabled in PR-09).
- **Exit gate**: All PR-01 golden snapshots pass with 0 diffs; live check `curl /api/v1/does-not-exist` returns `404` JSON `ApiResponseEnvelope` in both dev and prod with no `X-Powered-By` header; unit tests for config, errors, redaction, and architecture script pass.

### PR-05: PostgreSQL 18 + Drizzle Schema, Baseline Migration, and Least-Privilege Roles (F3)
- **Scope**:
  - Install `@electric-sql/pglite@0.5.17` (exact pin), `drizzle-orm`, and `drizzle-kit` (`devDependency`).
  - Create `server/db/schema/{identity,jobs,results,security,operations,index}.ts` covering all 30 existing tables + `sse_tickets` + `job_concurrency_locks` + all indexes (restoring the 3 v5 indexes previously missing on PG).
  - Add `drizzle.config.ts`, generate `server/db/migrations/0000_baseline.sql`, and add `server/db/migrations/0001_roles_and_grants.sql` (`cf_app` role: `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`, `REVOKE CREATE ON SCHEMA public FROM PUBLIC`, `SELECT`/`INSERT` only on `audit_logs` and `audit_merkle_batches`).
  - Create `server/db/client.ts` (selects PGlite `./data/pg18` vs `node-postgres` via `config.databaseUrl`; exports `AppDb` and `withAppTransaction()` executing `SET LOCAL ROLE cf_app` on PGlite).
  - Create `server/db/migrate.ts` (`npm run db:migrate`, `MIGRATE_ON_START` support, `pg_advisory_lock`, Drizzle migrator + `schema_migrations` SHA-256 checksum tracking).
  - Upgrade `/api/v1/health` to real async DB + migration probe (`503` if degraded/unhealthy).
  - Add `postgres:18-alpine` service container to `ci.yml` and `tests/db-foundations.test.ts` asserting `SHOW server_version` starts with `18.`, persistence across PGlite reopen, idempotent advisory-locked migrations, and `cf_app` blocking `UPDATE`/`DELETE` on `audit_logs` and DDL.
- **Exit gate**: `tests/db-foundations.test.ts` passes on BOTH PGlite `0.5.17` (AI Studio) and `postgres:18-alpine` (CI); all existing tests remain green.

### PR-06: Repository Migration Batch A — Settings, Cluster, Webhooks, Backups, Agents (F4)
- **Scope**:
  - Create `settingsRepository.ts`, `clusterRepository.ts`, `webhooksRepository.ts`, `agentsRepository.ts` in `server/db/repositories/`.
  - Migrate `server/clusterLeader.ts` (removing dual SQLite lease path), `server/retention.ts`, `server/metrics.ts`, `server/security.ts` (rate limits backed by `rate_limit_buckets`), `server/webhooks.ts`, `server/backups.ts` (preserving append-only `audit_logs`), `server/agentTransport.ts`, and routes `highScaleRoutes.ts`, `migrationsTelemetry.ts`, `fleetUpdates.ts`, `agentProtocolRoutes.ts`.
- **Exit gate**: All golden, unit, and DB tests pass on PGlite 18.7 and CI PG 18.

### PR-07: Repository Migration Batch B — DAG, XCom, Async Results, Outbox, Artifacts (F4)
- **Scope**:
  - Create `resultsRepository.ts` and DAG/XCom methods in `jobsRepository.ts`.
  - Migrate `server/dag.ts`, `server/xcom.ts`, `server/resultDelivery.ts` (implementing D3 so multi-replica never depends on local container disk), and `server/routes/asyncConnectorsDag.ts`.
- **Exit gate**: `tests/async-results-outbox.test.ts`, `tests/v2-architecture.test.ts`, and golden tests pass on PGlite 18.7 and CI PG 18.

### PR-08: Repository Migration Batch C — Jobs, Runs, LogBatcher, Scheduler, Executor (F4)
- **Scope**:
  - Complete `jobsRepository.ts` (including atomic `claimDueJobsWindow` with `FOR UPDATE SKIP LOCKED` + transactional `next_run_at` update, and PostgreSQL-backed `job_concurrency_locks`).
  - Migrate `server/logBatcher.ts`, `server/scheduler.ts`, `server/executor.ts`, `server/routes/jobsRunsRoutes.ts`.
  - Fix `server.ts:38`: stop passing `{ startScheduler: true }` unconditionally so `CRONFORGE_ROLE=api` never runs `CronScheduler`; add dedicated unit test.
- **Exit gate**: `tests/schedule-policies.test.ts`, `tests/v3-highscale-load.test.ts`, role-isolation test, and golden tests pass on PGlite 18.7 and CI PG 18.

### PR-09: Repository Migration Batch D — Audit, KMS, Identity, Seed, and SQLite Removal (F4)
- **Scope**:
  - Create `auditRepository.ts` (advisory-locked `pg_advisory_xact_lock` linear SHA-256 hash chain under `cf_app` `INSERT`/`SELECT` only) and `securityRepository.ts` (`roles`, `users`, `sessions`, `api_keys`, `sse_tickets`, `kms_keys`, `secrets_vault`).
  - Migrate `server/merkleAudit.ts`, `server/kms.ts`, `server/sseTickets.ts`, `server/platform.ts`, `server/seedCatalog.ts`, `server/routes/auditLogsRoutes.ts`, `server/routes/secretsWebhooksKeys.ts`, `server/routes/securityAdminRoutes.ts`; make `createPlatform()` async.
  - Delete `server/migrations.ts`, `server/pgAdapter.ts`, `server/repository.ts`, and all `node:sqlite` code in `server/db.ts`.
  - Enable zero-`node:sqlite` and zero-SQL-outside-`server/db/` checks in `scripts/check-architecture.mjs`.
  - Update `tests/problem3-split-brain.test.ts` to spin up two independent `createPlatform()` instances (API + Scheduler) on one shared PostgreSQL 18 database and assert full shared visibility of jobs, runs, sessions, KMS secrets, SSE tickets, and unified audit hash chain.
- **Exit gate**: Zero `node:sqlite` references in repo; Problem 3 multi-instance test PASSES on both PGlite 18.7 and CI `postgres:18-alpine`; all PR-01 golden snapshots pass with 0 diffs; `npm run dev` boots cleanly in AI Studio with `./data/pg18` persistence across restarts.

### PR-10: HA Docker Compose Stack Upgrade and Live Verification (F5)
- **Scope**:
  - Upgrade `docker-compose.highscale.yml`: `postgres:18-alpine` with volume mounted at `/var/lib/postgresql`, init SQL creating owner (`cronforge_migrator`) and `cf_app` roles, one-shot `cronforge-migrate` service running `npm run db:migrate` before API/scheduler start, least-privilege `cf_app` connection string for `cronforge-api` and `cronforge-scheduler`, reverse proxy (per D4) fronting `cronforge-api` (`replicas: 2`, no host port conflict).
  - Add `npm run db:reset` (dev-only) and verify `docker compose -f docker-compose.highscale.yml config -q` in CI.
  - Run real Docker Compose HA smoke test locally or in CI: create job via API -> verify scheduler executes it -> verify login session survives across both API replicas -> verify KMS secret decrypts across replicas. (**Cannot be executed in AI Studio; must be verified on local Docker or CI runner.**)
- **Exit gate**: Real Docker Compose HA stack boots healthy with 2 API replicas + 1 scheduler + PG 18 and passes live HA smoke check.

### PR-11: Shared Contracts, Dependency Hygiene, Silent Catch Elimination, and Rust Errors (F5)
- **Scope**:
  - Extract shared domain types and Zod schemas into `shared/{types,schemas,constants}.ts`; remove duplication between `server/types.ts` (525 lines) and `src/types.ts` (614 lines); centralize response/pagination helpers in `server/http/`.
  - Move build/type packages (`vite`, `@tailwindcss/vite`, `@vitejs/plugin-react`, 5 `@types/*`) from `dependencies` to `devDependencies` (verify `scripts/package-release.mjs` and `scripts/smoke-test-release.mjs`).
  - Audit and resolve all 113 silent/empty `catch` paths across `server/` and `agent/` (either handle explicitly, log with structured `logger.warn`/`debug` + reason, or rethrow).
  - Refactor `rust-runner/src/main.rs` to a typed `RunnerError` enum with `serde_json` error serialization (verified in CI `rust-runner-matrix`).
- **Exit gate**: `npm audit --omit=dev --audit-level=high` clean; 0 unintended silent catch blocks; `scripts/smoke-test-release.mjs` passes; Rust 3-OS CI passes.

### PR-12: Frontend Hooks, Shared UI Primitives, and Monolith Decomposition (F5)
- **Scope**:
  - Add `src/hooks/useApiQuery.ts`, `src/hooks/usePaginatedQuery.ts`, and `src/components/ui/{FormField,ConfirmDialog,StateBanner}.tsx`; consolidate `BrandMark.tsx` into `src/components/ui/BrandLogo.tsx`.
  - Split oversized files without changing behavior:
    - `server/executor.ts` (1,771 lines) -> `server/runners/{nodeRunner,rustRunner,containerRunner}.ts` + orchestration
    - `server/routes/jobsRunsRoutes.ts` (1,064 lines) -> `jobsRoutes.ts` + `runsDlqRoutes.ts`
    - `src/pages/JobsPage.tsx` (1,466 lines) -> extract `JobFormDrawer.tsx`, `JobVersionsDrawer.tsx`, `JobTemplatesPicker.tsx`
    - `src/pages/SecurityPage.tsx` (1,370 lines) -> extract remaining inline tabs to `src/components/security/`
  - Delete orphaned images `src/assets/images/cronforge_hero_banner_*.jpg` and `cronforge_login_desktop_preview_*.jpg`.
- **Exit gate**: All unit, golden, and Playwright E2E smoke tests pass; `npm run lint` and `npm run build` pass.

### PR-13: Documentation, ADRs, and CHANGELOG for 1.0.0 (F6)
- **Scope**:
  - Write `docs/adr/0001-single-dialect-postgresql-18-with-pglite.md`, `0002-drizzle-orm-and-single-migration-pipeline.md`, and `0003-least-privilege-roles-and-append-only-audit.md`.
  - Update `README.md`, `README.it.md`, `AGENTS.md`, `CONTRIBUTING.md`, `docs-site/docs/{en,it}/`, and `docs-site/assets/badges/storage.svg` (`PostgreSQL 18 · PGlite`).
  - Run `npm run docs:sync` and `npm run docs:build` (verify zero warnings on EN + IT + Scalar).
  - Finalize `CHANGELOG.md` for `1.0.0`.
- **Exit gate**: Zero stale references to SQLite or PostgreSQL 16; bilingual docs build cleanly; `docs-pages.yml` deploys cleanly.

### PR-14: Final 1.0.0 Release Verification Gate (F6)
- **Scope**:
  - Execute the full release checklist:
    1. `npm run lint` (Biome + strict `tsc` + architecture rules + Rust `fmt`/`clippy`)
    2. `npm audit --omit=dev --audit-level=high`
    3. `npm test` on PGlite 18.7 AND against real `postgres:18-alpine` (including `SHOW server_version` `18.*`, `cf_app` audit immutability, and Problem 3 multi-instance test)
    4. Playwright E2E smoke green
    5. Real Docker Compose HA smoke green (2 API replicas + 1 scheduler + PG 18)
    6. `npm run build` + `npm run docs:build`
    7. `scripts/package-release.mjs` + `scripts/smoke-test-release.mjs`
  - Only after all 7 gates are green on `main`, cut tag `v1.0.0` (triggering `.github/workflows/release.yml`).

---

## 4. Per-PR Operating Rhythm (Solo Maintainer + Coding Agents)

To keep context sharp and prevent drift across sessions:
1. Open one GitHub Issue per PR (`PR-01` through `PR-14`) copying its Scope and Exit Gate.
2. Start a fresh branch from `main` matching the table in Section 2.
3. Ask the coding agent to execute **only that PR's scope** and run its exact Exit Gate before proposing the merge.
4. For PRs marked **Local / CI** (`PR-03`, `PR-05`, `PR-09`, `PR-10`, `PR-11`, `PR-14`), wait for GitHub Actions (including the `postgres:18-alpine` and 3-OS Rust jobs) to turn green before merging and moving to the next PR.
