import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import { createDatabaseHandle } from '../server/db/client.js';
import { runMigrations } from '../server/db/migrate.js';
import { auditLogs, auditMerkleBatches, roles } from '../server/db/schema/index.js';

const PG_URL = process.env.TEST_DATABASE_URL?.trim();

test('PostgreSQL 18 Foundations: version 18.*, idempotent migrations, disk persistence, restored v5 indexes & cf_app append-only enforcement', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-pg18-foundations-'));
  const dataDir = path.join(tmpDir, 'pg18');

  try {
    // 1. Open handle (uses TEST_DATABASE_URL in CI against postgres:18-alpine, or embedded PGlite 0.5.17 locally)
    const handle = await createDatabaseHandle(PG_URL ? { databaseUrl: PG_URL } : { dataDir });

    try {
      // Assert PostgreSQL 18 major version everywhere
      const verRes = await handle.executeRaw('SHOW server_version');
      const serverVersion = String(verRes.rows[0]?.server_version ?? '');
      assert.ok(
        serverVersion.startsWith('18.'),
        `Expected PostgreSQL 18.*, got "${serverVersion}" (driver=${handle.driver})`
      );

      // Run migrations cleanly (baseline + roles/grants)
      const firstRun = await runMigrations(handle);
      assert.ok(firstRun.currentVersion >= 1, 'Expected at least v0 and v1 migrations applied');

      // Second run must be 100% idempotent (0 newly applied)
      const secondRun = await runMigrations(handle);
      assert.equal(secondRun.applied.length, 0, 'Repeated runMigrations must apply 0 migrations');
      assert.equal(secondRun.currentVersion, firstRun.currentVersion);

      // Verify all 3 previously-missing v5 PostgreSQL indexes exist
      const idxRes = await handle.executeRaw(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname IN (
          'idx_run_results_state', 'idx_state_outbox_run', 'idx_state_rules_event'
        )`
      );
      const foundIndexes = new Set(idxRes.rows.map((r) => String(r.indexname)));
      assert.equal(foundIndexes.has('idx_run_results_state'), true, 'Missing idx_run_results_state');
      assert.equal(foundIndexes.has('idx_state_outbox_run'), true, 'Missing idx_state_outbox_run');
      assert.equal(foundIndexes.has('idx_state_rules_event'), true, 'Missing idx_state_rules_event');

      // Health check reports healthy PostgreSQL 18 with applied migrations
      const health = await handle.healthCheck();
      assert.equal(health.ok, true);
      assert.ok(health.serverVersion.startsWith('18.'));
      assert.ok(health.appliedMigrations >= 2);

      // 2. Enforce least-privilege cf_app role (append-only audit_logs + audit_merkle_batches, DDL blocked)
      await handle.withAppTransaction(async (tx) => {
        // Operational table write succeeds
        await tx
          .insert(roles)
          .values({
            id: 'role_pg18_test',
            name: 'PG18 Test Role',
            description: 'Temporary verification role',
            permissionsJson: '[]',
            isSystem: 0,
          })
          .onConflictDoNothing();

        // Append-only INSERT on audit_logs succeeds
        await tx.insert(auditLogs).values({
          ts: new Date(),
          actorId: 'usr_test',
          actorEmail: 'test@cronforge.io',
          action: 'FOUNDATIONS_CHECK',
          resourceType: 'system',
          resourceId: 'pg18',
          detailsJson: '{}',
          ipAddress: '127.0.0.1',
          prevHash: 'GENESIS',
          recordHash: 'a'.repeat(64),
        });

        // Append-only INSERT on audit_merkle_batches succeeds
        await tx
          .insert(auditMerkleBatches)
          .values({
            id: 'merkle_test_1',
            firstAuditId: 1,
            lastAuditId: 1,
            leafCount: 1,
            merkleRoot: 'b'.repeat(64),
            prevBatchHash: 'GENESIS',
            createdAt: new Date(),
          })
          .onConflictDoNothing();
      });

      const isPermissionDenied = (err: unknown): boolean => {
        const e = err as { message?: string; cause?: { message?: string } };
        const combined = `${e?.message ?? ''} ${e?.cause?.message ?? ''}`;
        return /permission denied|must be owner/i.test(combined);
      };

      // UPDATE on audit_logs must be DENIED under cf_app
      await assert.rejects(
        () =>
          handle.withAppTransaction(async (tx) => {
            await tx.execute(sql`UPDATE audit_logs SET action = 'TAMPERED' WHERE resource_id = 'pg18'`);
          }),
        isPermissionDenied,
        'cf_app must NOT be allowed to UPDATE audit_logs'
      );

      // DELETE on audit_logs must be DENIED under cf_app
      await assert.rejects(
        () =>
          handle.withAppTransaction(async (tx) => {
            await tx.execute(sql`DELETE FROM audit_logs WHERE resource_id = 'pg18'`);
          }),
        isPermissionDenied,
        'cf_app must NOT be allowed to DELETE from audit_logs'
      );

      // UPDATE on audit_merkle_batches must be DENIED under cf_app
      await assert.rejects(
        () =>
          handle.withAppTransaction(async (tx) => {
            await tx.execute(sql`UPDATE audit_merkle_batches SET merkle_root = '0' WHERE id = 'merkle_test_1'`);
          }),
        isPermissionDenied,
        'cf_app must NOT be allowed to UPDATE audit_merkle_batches'
      );

      // DDL (CREATE TABLE) must be DENIED under cf_app
      await assert.rejects(
        () =>
          handle.withAppTransaction(async (tx) => {
            await tx.execute(sql`CREATE TABLE rogue_table (id INT)`);
          }),
        isPermissionDenied,
        'cf_app must NOT be allowed to execute CREATE TABLE'
      );

      // DDL (ALTER TABLE) must be DENIED under cf_app
      await assert.rejects(
        () =>
          handle.withAppTransaction(async (tx) => {
            await tx.execute(sql`ALTER TABLE roles ADD COLUMN rogue TEXT`);
          }),
        isPermissionDenied,
        'cf_app must NOT be allowed to execute ALTER TABLE'
      );
    } finally {
      await handle.close();
    }

    // 3. Reopen PGlite from disk to prove durability across process restarts
    if (!PG_URL) {
      const reopened = await createDatabaseHandle({ dataDir });
      try {
        const res = await reopened.executeRaw(
          `SELECT action FROM audit_logs WHERE resource_id = 'pg18' LIMIT 1`
        );
        assert.equal(res.rows[0]?.action, 'FOUNDATIONS_CHECK', 'Data must survive PGlite close & reopen');
      } finally {
        await reopened.close();
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
