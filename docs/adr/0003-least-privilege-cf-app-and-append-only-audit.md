# ADR-0003: Least-Privilege Application Role (cf_app) and Append-Only Audit Enforcement

- **Status**: Accepted
- **Date**: 2026-12-21
- **Release Target**: 1.0.0

## Context

CronForge provides a SHA-256 hash-chained Audit Log anchored with periodic Merkle batches. Previously, the application connected to the database with full owner/superuser privileges, meaning a compromised application process or SQL bug could execute DDL (`DROP TABLE`, `ALTER TABLE`) or rewrite historical `audit_logs` and `audit_merkle_batches` rows.

## Decision

1. **Separate schema-owner and runtime roles**:
   - Schema owner (`cf_owner`, used only by `npm run db:migrate` via `DATABASE_ADMIN_URL` or `cronforge-migrate`): owns tables and executes DDL migrations.
   - Application runtime role (`cf_app`, `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`, initialized by `docker/postgres/init-roles.sh` and granted privileges in `server/db/migrations/0001_roles_and_grants.sql`): used by `cronforge-api` and `cronforge-scheduler` at runtime.
2. **Database-enforced append-only audit tables**:
   - On `audit_logs` and `audit_merkle_batches`, `cf_app` receives strictly `SELECT` and `INSERT` privileges (plus sequence `USAGE`/`SELECT`). `UPDATE`, `DELETE`, and `TRUNCATE` are explicitly revoked at the PostgreSQL privilege layer.
   - `CREATE` on schema `public` is revoked from `cf_app` so the runtime process cannot alter schema structure.
3. **Identical enforcement on PGlite**:
   - Because PGlite opens an in-process superuser session, `DbHandle.withAppTransaction()` executes `SET LOCAL ROLE cf_app` inside transactions when enforcing application privileges, ensuring the exact same database-level guardrails are exercised locally and in automated tests (`tests/db-foundations.test.ts`).
4. **Single-tenant boundary (no Row-Level Security)**:
   - CronForge is a single-organization self-hosted control plane where access control is enforced by RBAC permissions (`requirePermission`) rather than multi-tenant data isolation. Tenant Row-Level Security (RLS) is therefore intentionally omitted to avoid unnecessary query complexity.

## Consequences

- **Positive**: Even if the runtime application layer were compromised, PostgreSQL itself blocks modification or deletion of audit history and rejects unauthorized DDL.
- **Positive**: Automated tests verify that `UPDATE` and `DELETE` against `audit_logs` fail with PostgreSQL permission errors under `cf_app` on both PGlite and real PostgreSQL 18.
- **Trade-off**: Production deployments must provision both owner credentials for migrations (`DATABASE_ADMIN_URL`) and runtime credentials for the app (`DATABASE_URL`), automated out of the box in `docker-compose.highscale.yml`.
