import { and, asc, desc, eq, gt, gte, lte, sql } from 'drizzle-orm';
import { computeAuditRecordHash } from '../../crypto.js';
import type { DatabaseHandle } from '../client.js';
import {
  allowedMounts,
  auditLogs,
  auditMerkleBatches,
  backups,
  kmsKeys,
  secretsVault,
  webhooks,
} from '../schema/index.js';

const AUDIT_CHAIN_ADVISORY_LOCK_KEY = 88420200;
const GENESIS_AUDIT_HASH = 'GENESIS_00000000000000000000000000000000000000000000000000000000';

export interface AuditRecordRow {
  id: number;
  ts: string;
  actorId: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  detailsJson: string;
  ipAddress: string;
  prevHash: string;
  recordHash: string;
}

export class SecurityRepository {
  constructor(private readonly handle: DatabaseHandle) {}

  // ==================== KMS KEYS ====================

  public async listKmsKeys(): Promise<
    Array<{ version: number; saltHex: string; status: string; createdAt: string; rotatedAt: string | null }>
  > {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(kmsKeys).orderBy(desc(kmsKeys.version));
      return rows.map((r) => ({
        version: r.version,
        saltHex: r.saltHex,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
        rotatedAt: r.rotatedAt ? r.rotatedAt.toISOString() : null,
      }));
    });
  }

  public async getActiveKmsKey(): Promise<{ version: number; saltHex: string } | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ version: kmsKeys.version, saltHex: kmsKeys.saltHex })
        .from(kmsKeys)
        .where(eq(kmsKeys.status, 'ACTIVE'))
        .orderBy(desc(kmsKeys.version))
        .limit(1);
      return rows[0] ?? null;
    });
  }

  public async getKmsKeyByVersion(version: number): Promise<{ version: number; saltHex: string } | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ version: kmsKeys.version, saltHex: kmsKeys.saltHex })
        .from(kmsKeys)
        .where(eq(kmsKeys.version, version))
        .limit(1);
      return rows[0] ?? null;
    });
  }

  public async insertInitialKmsKey(version: number, saltHex: string, createdAt = new Date()): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx
        .insert(kmsKeys)
        .values({ version, saltHex, status: 'ACTIVE', createdAt, rotatedAt: null })
        .onConflictDoNothing();
    });
  }

  public async commitKmsRotation(params: {
    nextVersion: number;
    nextSaltHex: string;
    now: Date;
    updatedSecrets: Array<{ id: string; ciphertext: string }>;
    updatedWebhooks: Array<{ id: string; ciphertext: string }>;
    updatedBackups: Array<{ id: string; ciphertext: string; sizeBytes: number }>;
    audit: {
      actorId: string;
      actorEmail: string;
      previousVersion: number;
      ipAddress?: string;
    };
  }): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx
        .update(kmsKeys)
        .set({ status: 'RETIRED', rotatedAt: params.now })
        .where(eq(kmsKeys.status, 'ACTIVE'));

      await tx.insert(kmsKeys).values({
        version: params.nextVersion,
        saltHex: params.nextSaltHex,
        status: 'ACTIVE',
        createdAt: params.now,
        rotatedAt: null,
      });

      for (const s of params.updatedSecrets) {
        await tx
          .update(secretsVault)
          .set({ ciphertext: s.ciphertext, kmsKeyVersion: params.nextVersion, updatedAt: params.now })
          .where(eq(secretsVault.id, s.id));
      }

      for (const w of params.updatedWebhooks) {
        await tx
          .update(webhooks)
          .set({ secretCiphertext: w.ciphertext, kmsKeyVersion: params.nextVersion, updatedAt: params.now })
          .where(eq(webhooks.id, w.id));
      }

      for (const b of params.updatedBackups) {
        await tx
          .update(backups)
          .set({
            payloadCiphertext: b.ciphertext,
            kmsKeyVersion: params.nextVersion,
            sizeBytes: b.sizeBytes,
          })
          .where(eq(backups.id, b.id));
      }

      // Append audit record atomically within the same transaction using advisory lock
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${AUDIT_CHAIN_ADVISORY_LOCK_KEY})`);
      const prevRows = await tx
        .select({ recordHash: auditLogs.recordHash })
        .from(auditLogs)
        .orderBy(desc(auditLogs.id))
        .limit(1);
      const prevHash = prevRows[0]?.recordHash ?? GENESIS_AUDIT_HASH;
      const tsIso = params.now.toISOString();
      const detailsJson = JSON.stringify({
        previousVersion: params.audit.previousVersion,
        newVersion: params.nextVersion,
        reencryptedSecrets: params.updatedSecrets.length,
        reencryptedWebhooks: params.updatedWebhooks.length,
        reencryptedBackups: params.updatedBackups.length,
      });
      const ipAddress = params.audit.ipAddress ?? '127.0.0.1';
      const recordHash = computeAuditRecordHash(prevHash, {
        ts: tsIso,
        actorId: params.audit.actorId,
        actorEmail: params.audit.actorEmail,
        action: 'KMS_KEY_ROTATED',
        resourceType: 'kms_key',
        resourceId: `v${params.nextVersion}`,
        detailsJson,
        ipAddress,
      });
      await tx.insert(auditLogs).values({
        ts: params.now,
        actorId: params.audit.actorId,
        actorEmail: params.audit.actorEmail,
        action: 'KMS_KEY_ROTATED',
        resourceType: 'kms_key',
        resourceId: `v${params.nextVersion}`,
        detailsJson,
        ipAddress,
        prevHash,
        recordHash,
      });
    });
  }

  // ==================== SECRETS VAULT ====================

  public async listSecrets(): Promise<
    Array<{
      id: string;
      keyName: string;
      scope: string;
      jobId: string | null;
      description: string;
      ciphertext: string;
      kmsKeyVersion: number;
      createdBy: string;
      updatedAt: string;
    }>
  > {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(secretsVault).orderBy(asc(secretsVault.keyName));
      return rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() }));
    });
  }

  public async listSecretsForJob(jobId?: string | null) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          keyName: secretsVault.keyName,
          scope: secretsVault.scope,
          jobId: secretsVault.jobId,
          ciphertext: secretsVault.ciphertext,
        })
        .from(secretsVault)
        .where(
          jobId
            ? sql`(${secretsVault.scope} = 'global') OR (${secretsVault.scope} = 'job' AND ${secretsVault.jobId} = ${jobId})`
            : eq(secretsVault.scope, 'global')
        );
      return rows;
    });
  }

  public async countKmsKeys(): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select({ count: sql<number>`count(*)::int` }).from(kmsKeys);
      return Number(rows[0]?.count ?? 0);
    });
  }

  public async countSecrets(): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select({ count: sql<number>`count(*)::int` }).from(secretsVault);
      return Number(rows[0]?.count ?? 0);
    });
  }

  public async countAuditLogs(): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select({ count: sql<number>`count(*)::int` }).from(auditLogs);
      return Number(rows[0]?.count ?? 0);
    });
  }

  public async countAllowedMounts(): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select({ count: sql<number>`count(*)::int` }).from(allowedMounts);
      return Number(rows[0]?.count ?? 0);
    });
  }

  public async getSecretByKeyName(keyName: string, scope = 'global', jobId?: string | null) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(secretsVault)
        .where(
          jobId
            ? and(eq(secretsVault.keyName, keyName), eq(secretsVault.scope, scope), eq(secretsVault.jobId, jobId))
            : and(eq(secretsVault.keyName, keyName), eq(secretsVault.scope, scope))
        )
        .limit(1);
      const r = rows[0];
      return r ? { ...r, updatedAt: r.updatedAt.toISOString() } : null;
    });
  }

  public async getSecretById(id: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(secretsVault).where(eq(secretsVault.id, id)).limit(1);
      const r = rows[0];
      return r ? { ...r, updatedAt: r.updatedAt.toISOString() } : null;
    });
  }

  public async upsertSecret(input: {
    id: string;
    keyName: string;
    scope: string;
    jobId: string | null;
    description: string;
    ciphertext: string;
    kmsKeyVersion: number;
    createdBy: string;
    updatedAt: Date;
  }): Promise<{ id: string; created: boolean }> {
    return this.handle.withAppTransaction(async (tx) => {
      const existing = await tx
        .select({ id: secretsVault.id })
        .from(secretsVault)
        .where(
          input.jobId
            ? and(
                eq(secretsVault.keyName, input.keyName),
                eq(secretsVault.scope, input.scope),
                eq(secretsVault.jobId, input.jobId)
              )
            : and(
                eq(secretsVault.keyName, input.keyName),
                eq(secretsVault.scope, input.scope),
                sql`${secretsVault.jobId} IS NULL`
              )
        )
        .limit(1);

      if (existing[0]) {
        await tx
          .update(secretsVault)
          .set({
            description: input.description,
            ciphertext: input.ciphertext,
            kmsKeyVersion: input.kmsKeyVersion,
            createdBy: input.createdBy,
            updatedAt: input.updatedAt,
          })
          .where(eq(secretsVault.id, existing[0].id));
        return { id: existing[0].id, created: false };
      }

      await tx.insert(secretsVault).values(input);
      return { id: input.id, created: true };
    });
  }

  public async deleteSecret(id: string): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const deleted = await tx.delete(secretsVault).where(eq(secretsVault.id, id)).returning({ id: secretsVault.id });
      return deleted.length > 0;
    });
  }

  // ==================== APPEND-ONLY AUDIT LOGS (SERIALIZED VIA ADVISORY LOCK) ====================

  public async appendAudit(entry: {
    actorId: string;
    actorEmail: string;
    action: string;
    resourceType: string;
    resourceId: string;
    details?: Record<string, unknown>;
    ipAddress?: string;
    ts?: Date;
  }): Promise<AuditRecordRow> {
    return this.handle.withAppTransaction(async (tx) => {
      // Serialize hash-chain appends across all replicas within this transaction
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${AUDIT_CHAIN_ADVISORY_LOCK_KEY})`);
      const prevRows = await tx
        .select({ recordHash: auditLogs.recordHash })
        .from(auditLogs)
        .orderBy(desc(auditLogs.id))
        .limit(1);
      const prevHash = prevRows[0]?.recordHash ?? GENESIS_AUDIT_HASH;
      const now = entry.ts ?? new Date();
      const tsIso = now.toISOString();
      const detailsJson = JSON.stringify(entry.details ?? {});
      const ipAddress = entry.ipAddress ?? '127.0.0.1';
      const recordHash = computeAuditRecordHash(prevHash, {
        ts: tsIso,
        actorId: entry.actorId,
        actorEmail: entry.actorEmail,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
        detailsJson,
        ipAddress,
      });

      const inserted = await tx
        .insert(auditLogs)
        .values({
          ts: now,
          actorId: entry.actorId,
          actorEmail: entry.actorEmail,
          action: entry.action,
          resourceType: entry.resourceType,
          resourceId: entry.resourceId,
          detailsJson,
          ipAddress,
          prevHash,
          recordHash,
        })
        .returning();

      const row = inserted[0];
      return {
        ...row,
        id: Number(row.id),
        ts: row.ts.toISOString(),
      };
    });
  }

  public async listAuditPaginated(params: {
    limit: number;
    offset: number;
    action?: string;
    resourceType?: string;
    actorEmail?: string;
    search?: string;
  }): Promise<{ items: AuditRecordRow[]; total: number }> {
    return this.handle.withAppTransaction(async (tx) => {
      const conditions = [];
      if (params.action) conditions.push(eq(auditLogs.action, params.action));
      if (params.resourceType) conditions.push(eq(auditLogs.resourceType, params.resourceType));
      if (params.actorEmail) {
        const actorPattern = `%${params.actorEmail}%`;
        conditions.push(sql`${auditLogs.actorEmail} ILIKE ${actorPattern}`);
      }
      if (params.search) {
        const pattern = `%${params.search}%`;
        conditions.push(
          sql`(${auditLogs.action} ILIKE ${pattern} OR ${auditLogs.actorEmail} ILIKE ${pattern} OR ${auditLogs.resourceId} ILIKE ${pattern} OR ${auditLogs.detailsJson} ILIKE ${pattern})`
        );
      }
      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [countRows, rows] = await Promise.all([
        tx
          .select({ count: sql<number>`count(*)::int` })
          .from(auditLogs)
          .where(whereClause),
        tx
          .select()
          .from(auditLogs)
          .where(whereClause)
          .orderBy(desc(auditLogs.id))
          .limit(params.limit)
          .offset(params.offset),
      ]);

      return {
        total: Number(countRows[0]?.count ?? 0),
        items: rows.map((r) => ({ ...r, id: Number(r.id), ts: r.ts.toISOString() })),
      };
    });
  }

  public async listAllAuditAsc(): Promise<AuditRecordRow[]> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(auditLogs).orderBy(asc(auditLogs.id));
      return rows.map((r) => ({ ...r, id: Number(r.id), ts: r.ts.toISOString() }));
    });
  }

  public async listAuditAfter(afterId: number, limit: number): Promise<Array<{ id: number; recordHash: string }>> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ id: auditLogs.id, recordHash: auditLogs.recordHash })
        .from(auditLogs)
        .where(gt(auditLogs.id, afterId))
        .orderBy(asc(auditLogs.id))
        .limit(limit);
      return rows.map((r) => ({ id: Number(r.id), recordHash: r.recordHash }));
    });
  }

  public async listAuditRange(firstId: number, lastId: number): Promise<Array<{ id: number; recordHash: string }>> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ id: auditLogs.id, recordHash: auditLogs.recordHash })
        .from(auditLogs)
        .where(and(gte(auditLogs.id, firstId), lte(auditLogs.id, lastId)))
        .orderBy(asc(auditLogs.id));
      return rows.map((r) => ({ id: Number(r.id), recordHash: r.recordHash }));
    });
  }

  public async countAuditAfter(afterId: number): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(auditLogs)
        .where(gt(auditLogs.id, afterId));
      return Number(rows[0]?.count ?? 0);
    });
  }

  // ==================== APPEND-ONLY AUDIT MERKLE BATCHES ====================

  public async getLatestMerkleBatch() {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(auditMerkleBatches)
        .orderBy(desc(auditMerkleBatches.lastAuditId))
        .limit(1);
      const r = rows[0];
      return r ? { ...r, createdAt: r.createdAt.toISOString() } : null;
    });
  }

  public async insertMerkleBatch(input: {
    id: string;
    firstAuditId: number;
    lastAuditId: number;
    leafCount: number;
    merkleRoot: string;
    prevBatchHash: string;
    createdAt: Date;
  }): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(auditMerkleBatches).values(input);
    });
  }

  public async listMerkleBatches(limit: number) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(auditMerkleBatches)
        .orderBy(desc(auditMerkleBatches.lastAuditId))
        .limit(limit);
      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  }

  public async listAllMerkleBatchesAsc() {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(auditMerkleBatches).orderBy(asc(auditMerkleBatches.firstAuditId));
      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  }

  // ==================== BACKUPS ====================

  public async listBackups() {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(backups).orderBy(desc(backups.createdAt));
      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  }

  public async getBackupById(id: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(backups).where(eq(backups.id, id)).limit(1);
      const r = rows[0];
      return r ? { ...r, createdAt: r.createdAt.toISOString() } : null;
    });
  }

  public async createBackup(input: {
    id: string;
    label: string;
    checksumSha256: string;
    kmsKeyVersion: number;
    sizeBytes: number;
    payloadCiphertext: string;
    createdBy: string;
    createdAt: Date;
  }): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(backups).values(input);
    });
  }

  // ==================== ALLOWED MOUNTS ====================

  public async listAllowedMounts() {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(allowedMounts).orderBy(desc(allowedMounts.createdAt));
      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  }

  public async getAllowedMountById(id: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(allowedMounts).where(eq(allowedMounts.id, id)).limit(1);
      const r = rows[0];
      return r ? { ...r, createdAt: r.createdAt.toISOString() } : null;
    });
  }

  public async createAllowedMount(input: {
    id: string;
    name: string;
    hostPath: string;
    containerPath: string;
    accessMode: string;
    description: string;
    enabled: number;
    createdBy: string;
    createdAt: Date;
  }): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(allowedMounts).values(input).onConflictDoNothing();
    });
  }

  public async updateAllowedMount(
    id: string,
    patch: Partial<{
      name: string;
      hostPath: string;
      containerPath: string;
      accessMode: string;
      description: string;
      enabled: number;
    }>
  ): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const updated = await tx
        .update(allowedMounts)
        .set(patch)
        .where(eq(allowedMounts.id, id))
        .returning({ id: allowedMounts.id });
      return updated.length > 0;
    });
  }

  public async deleteAllowedMount(id: string): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const deleted = await tx
        .delete(allowedMounts)
        .where(eq(allowedMounts.id, id))
        .returning({ id: allowedMounts.id });
      return deleted.length > 0;
    });
  }

  // ==================== TRANSACTIONAL SNAPSHOT EXPORT & RESTORE ====================

  public async exportBackupTables() {
    const {
      jobs,
      jobVersions,
      jobDependencies,
      roles,
      systemSettings,
    } = await import('../schema/index.js');
    return this.handle.withAppTransaction(async (tx) => {
      const [
        jobsRows,
        versionsRows,
        depsRows,
        secretsRows,
        webhooksRows,
        rolesRows,
        settingsRows,
        mountsRows,
      ] = await Promise.all([
        tx.select().from(jobs),
        tx.select().from(jobVersions),
        tx.select().from(jobDependencies),
        tx.select().from(secretsVault),
        tx.select().from(webhooks),
        tx.select().from(roles),
        tx.select().from(systemSettings),
        tx.select().from(allowedMounts),
      ]);

      return {
        jobs: jobsRows.map((j) => ({
          id: j.id,
          name: j.name,
          slug: j.slug,
          description: j.description,
          tags_json: j.tagsJson,
          runtime: j.runtime,
          status: j.status,
          cron_expression: j.cronExpression,
          timezone: j.timezone,
          working_dir: j.workingDir,
          timeout_seconds: j.timeoutSeconds,
          max_retries: j.maxRetries,
          retry_backoff_sec: j.retryBackoffSec,
          concurrency_policy: j.concurrencyPolicy,
          misfire_policy: j.misfirePolicy,
          misfire_grace_sec: j.misfireGraceSec,
          holiday_calendar: j.holidayCalendar,
          blackout_windows_json: j.blackoutWindowsJson,
          expected_exit_code: j.expectedExitCode,
          secret_keys_json: j.secretKeysJson,
          isolation_mode: j.isolationMode,
          container_image: j.containerImage,
          memory_limit_mb: j.memoryLimitMb,
          cpu_limit: j.cpuLimit,
          network_mode: j.networkMode,
          allowed_mount_ids_json: j.allowedMountIdsJson,
          target_agent_tag: j.targetAgentTag,
          current_version: j.currentVersion,
          script_body: j.scriptBody,
          http_url: j.httpUrl,
          http_method: j.httpMethod,
          http_headers_json: j.httpHeadersJson,
          next_run_at: j.nextRunAt ? j.nextRunAt.toISOString() : null,
          last_run_at: j.lastRunAt ? j.lastRunAt.toISOString() : null,
          last_run_status: j.lastRunStatus,
          avg_duration_ms: j.avgDurationMs,
          created_at: j.createdAt.toISOString(),
          updated_at: j.updatedAt.toISOString(),
        })),
        jobVersions: versionsRows.map((v) => ({
          id: v.id,
          job_id: v.jobId,
          version: v.version,
          script_body: v.scriptBody,
          script_sha256: v.scriptSha256,
          change_note: v.changeNote,
          created_by: v.createdBy,
          created_at: v.createdAt.toISOString(),
        })),
        jobDependencies: depsRows.map((d) => ({
          id: d.id,
          parent_job_id: d.parentJobId,
          child_job_id: d.childJobId,
          condition: d.condition,
          join_mode: d.joinMode,
          created_at: d.createdAt.toISOString(),
        })),
        secretsVault: secretsRows.map((s) => ({
          id: s.id,
          key_name: s.keyName,
          scope: s.scope,
          job_id: s.jobId,
          description: s.description,
          ciphertext: s.ciphertext,
          kms_key_version: s.kmsKeyVersion,
          created_by: s.createdBy,
          updated_at: s.updatedAt.toISOString(),
        })),
        webhooks: webhooksRows.map((w) => ({
          id: w.id,
          name: w.name,
          url: w.url,
          events_json: w.eventsJson,
          secret_ciphertext: w.secretCiphertext,
          kms_key_version: w.kmsKeyVersion,
          enabled: w.enabled,
          created_at: w.createdAt.toISOString(),
          updated_at: w.updatedAt.toISOString(),
        })),
        roles: rolesRows.map((r) => ({
          id: r.id,
          name: r.name,
          description: r.description,
          permissions_json: r.permissionsJson,
          is_system: r.isSystem,
        })),
        systemSettings: settingsRows.map((st) => ({
          key: st.key,
          value_json: st.valueJson,
          updated_at: st.updatedAt.toISOString(),
        })),
        allowedMounts: mountsRows.map((m) => ({
          id: m.id,
          name: m.name,
          host_path: m.hostPath,
          container_path: m.containerPath,
          access_mode: m.accessMode,
          description: m.description,
          enabled: m.enabled,
          created_by: m.createdBy,
          created_at: m.createdAt.toISOString(),
        })),
      };
    });
  }

  public async restoreBackupTables(params: {
    backupId: string;
    label: string;
    checksumSha256: string;
    restoredAt: Date;
    actor: { id: string; email: string; ip?: string };
    roles: Array<Record<string, unknown>>;
    jobs: Array<Record<string, unknown>>;
    jobVersions: Array<Record<string, unknown>>;
    jobDependencies: Array<Record<string, unknown>>;
    secrets: Array<Record<string, unknown>>;
    webhooks: Array<Record<string, unknown>>;
    settings: Array<Record<string, unknown>>;
    allowedMounts?: Array<Record<string, unknown>>;
  }): Promise<void> {
    const {
      jobs: jobsTable,
      jobVersions: versionsTable,
      jobDependencies: depsTable,
      roles: rolesTable,
      systemSettings: settingsTable,
    } = await import('../schema/index.js');

    const toDate = (v: unknown, fallback: Date): Date => {
      if (v instanceof Date) return v;
      if (typeof v === 'string' && v) {
        const d = new Date(v);
        if (!Number.isNaN(d.getTime())) return d;
      }
      return fallback;
    };

    await this.handle.withAppTransaction(async (tx) => {
      for (const r of params.roles) {
        await tx
          .insert(rolesTable)
          .values({
            id: String(r.id),
            name: String(r.name),
            description: String(r.description ?? ''),
            permissionsJson: String(r.permissions_json ?? '[]'),
            isSystem: Number(r.is_system ?? 1),
          })
          .onConflictDoUpdate({
            target: rolesTable.id,
            set: {
              name: String(r.name),
              description: String(r.description ?? ''),
              permissionsJson: String(r.permissions_json ?? '[]'),
              isSystem: Number(r.is_system ?? 1),
            },
          });
      }

      await tx.delete(depsTable);
      await tx.delete(versionsTable);
      await tx.delete(secretsVault);
      await tx.delete(webhooks);
      await tx.delete(jobsTable);

      if (params.allowedMounts) {
        await tx.delete(allowedMounts);
        for (const m of params.allowedMounts) {
          await tx.insert(allowedMounts).values({
            id: String(m.id),
            name: String(m.name),
            hostPath: String(m.host_path),
            containerPath: String(m.container_path),
            accessMode: String(m.access_mode ?? 'ro'),
            description: String(m.description ?? ''),
            enabled: Number(m.enabled ?? 1),
            createdBy: String(m.created_by ?? params.actor.email),
            createdAt: toDate(m.created_at, params.restoredAt),
          });
        }
      }

      for (const j of params.jobs) {
        await tx.insert(jobsTable).values({
          id: String(j.id),
          name: String(j.name),
          slug: String(j.slug),
          description: String(j.description ?? ''),
          tagsJson: String(j.tags_json ?? '[]'),
          runtime: String(j.runtime),
          status: String(j.status === 'RUNNING' ? 'ACTIVE' : (j.status ?? 'ACTIVE')),
          cronExpression: String(j.cron_expression),
          timezone: String(j.timezone ?? 'Europe/Rome'),
          workingDir: j.working_dir ? String(j.working_dir) : null,
          timeoutSeconds: Number(j.timeout_seconds ?? 30),
          maxRetries: Number(j.max_retries ?? 0),
          retryBackoffSec: Number(j.retry_backoff_sec ?? 5),
          concurrencyPolicy: String(j.concurrency_policy ?? 'FORBID_OVERLAP'),
          misfirePolicy: String(j.misfire_policy ?? 'SKIP'),
          misfireGraceSec: Number(j.misfire_grace_sec ?? 60),
          holidayCalendar: String(j.holiday_calendar ?? 'none'),
          blackoutWindowsJson: String(j.blackout_windows_json ?? '[]'),
          expectedExitCode: Number(j.expected_exit_code ?? 0),
          secretKeysJson: String(j.secret_keys_json ?? '[]'),
          isolationMode: String(j.isolation_mode ?? 'local'),
          containerImage: j.container_image ? String(j.container_image) : null,
          memoryLimitMb: Number(j.memory_limit_mb ?? 256),
          cpuLimit: Number(j.cpu_limit ?? 0.5),
          networkMode: String(j.network_mode ?? 'none'),
          allowedMountIdsJson: String(j.allowed_mount_ids_json ?? '[]'),
          targetAgentTag: j.target_agent_tag ? String(j.target_agent_tag) : null,
          currentVersion: Number(j.current_version ?? 1),
          scriptBody: String(j.script_body ?? ''),
          httpUrl: j.http_url ? String(j.http_url) : null,
          httpMethod: j.http_method ? String(j.http_method) : null,
          httpHeadersJson: String(j.http_headers_json ?? '{}'),
          nextRunAt: j.next_run_at ? toDate(j.next_run_at, params.restoredAt) : null,
          lastRunAt: j.last_run_at ? toDate(j.last_run_at, params.restoredAt) : null,
          lastRunStatus: j.last_run_status ? String(j.last_run_status) : null,
          avgDurationMs: Number(j.avg_duration_ms ?? 0),
          createdAt: toDate(j.created_at, params.restoredAt),
          updatedAt: toDate(j.updated_at, params.restoredAt),
        });
      }

      for (const v of params.jobVersions) {
        await tx.insert(versionsTable).values({
          id: String(v.id),
          jobId: String(v.job_id),
          version: Number(v.version ?? 1),
          scriptBody: String(v.script_body ?? ''),
          scriptSha256: String(v.script_sha256 ?? ''),
          changeNote: String(v.change_note ?? ''),
          createdBy: String(v.created_by ?? params.actor.email),
          createdAt: toDate(v.created_at, params.restoredAt),
        });
      }

      for (const d of params.jobDependencies) {
        await tx.insert(depsTable).values({
          id: String(d.id),
          parentJobId: String(d.parent_job_id),
          childJobId: String(d.child_job_id),
          condition: String(d.condition ?? 'ON_SUCCESS'),
          joinMode: String(d.join_mode ?? 'ALL_PARENTS'),
          createdAt: toDate(d.created_at, params.restoredAt),
        });
      }

      for (const s of params.secrets) {
        await tx.insert(secretsVault).values({
          id: String(s.id),
          keyName: String(s.key_name),
          scope: String(s.scope ?? 'global'),
          jobId: s.job_id ? String(s.job_id) : null,
          description: String(s.description ?? ''),
          ciphertext: String(s.ciphertext),
          kmsKeyVersion: Number(s.kms_key_version ?? 1),
          createdBy: String(s.created_by ?? params.actor.email),
          updatedAt: toDate(s.updated_at, params.restoredAt),
        });
      }

      for (const w of params.webhooks) {
        await tx.insert(webhooks).values({
          id: String(w.id),
          name: String(w.name),
          url: String(w.url),
          eventsJson: String(w.events_json ?? '[]'),
          secretCiphertext: String(w.secret_ciphertext),
          kmsKeyVersion: Number(w.kms_key_version ?? 1),
          enabled: Number(w.enabled ?? 1),
          createdAt: toDate(w.created_at, params.restoredAt),
          updatedAt: toDate(w.updated_at, params.restoredAt),
        });
      }

      for (const st of params.settings) {
        await tx
          .insert(settingsTable)
          .values({
            key: String(st.key),
            valueJson: String(st.value_json),
            updatedAt: toDate(st.updated_at, params.restoredAt),
          })
          .onConflictDoUpdate({
            target: settingsTable.key,
            set: {
              valueJson: String(st.value_json),
              updatedAt: toDate(st.updated_at, params.restoredAt),
            },
          });
      }

      await tx.execute(sql`SELECT pg_advisory_xact_lock(${AUDIT_CHAIN_ADVISORY_LOCK_KEY})`);
      const prevRows = await tx
        .select({ recordHash: auditLogs.recordHash })
        .from(auditLogs)
        .orderBy(desc(auditLogs.id))
        .limit(1);
      const prevHash = prevRows[0]?.recordHash ?? GENESIS_AUDIT_HASH;
      const tsIso = params.restoredAt.toISOString();
      const detailsJson = JSON.stringify({
        label: params.label,
        checksumSha256: params.checksumSha256,
        jobs: params.jobs.length,
        jobVersions: params.jobVersions.length,
        jobDependencies: params.jobDependencies.length,
        secrets: params.secrets.length,
        webhooks: params.webhooks.length,
      });
      const ipAddress = params.actor.ip ?? '127.0.0.1';
      const recordHash = computeAuditRecordHash(prevHash, {
        ts: tsIso,
        actorId: params.actor.id,
        actorEmail: params.actor.email,
        action: 'BACKUP_RESTORED',
        resourceType: 'backup',
        resourceId: params.backupId,
        detailsJson,
        ipAddress,
      });
      await tx.insert(auditLogs).values({
        ts: params.restoredAt,
        actorId: params.actor.id,
        actorEmail: params.actor.email,
        action: 'BACKUP_RESTORED',
        resourceType: 'backup',
        resourceId: params.backupId,
        detailsJson,
        ipAddress,
        prevHash,
        recordHash,
      });
    });
  }
}
