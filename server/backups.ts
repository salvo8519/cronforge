import crypto from 'node:crypto';
import { sha256Hex } from './crypto.js';
import type { ControlPlaneDb } from './db.js';
import type { KmsService } from './kms.js';

export interface BackupSummary {
  id: string;
  label: string;
  checksumSha256: string;
  kmsKeyVersion: number;
  sizeBytes: number;
  createdBy: string;
  createdAt: string;
}

export interface BackupRestoreResult {
  backupId: string;
  restoredAt: string;
  checksumSha256: string;
  counts: {
    jobs: number;
    jobVersions: number;
    jobDependencies: number;
    secrets: number;
    webhooks: number;
    allowedMounts: number;
    settings: number;
  };
}

interface SnapshotPayload {
  schemaVersion: string;
  createdAt: string;
  jobs?: Array<Record<string, unknown>>;
  jobVersions?: Array<Record<string, unknown>>;
  jobDependencies?: Array<Record<string, unknown>>;
  secretsVault?: Array<Record<string, unknown>>;
  webhooks?: Array<Record<string, unknown>>;
  roles?: Array<Record<string, unknown>>;
  systemSettings?: Array<Record<string, unknown>>;
  allowedMounts?: Array<Record<string, unknown>>;
}

export class BackupService {
  constructor(
    private readonly store: ControlPlaneDb,
    private readonly kms: KmsService
  ) {}

  public async listBackups(): Promise<BackupSummary[]> {
    const rows = await this.store.repos.security.listBackups();
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      checksumSha256: r.checksumSha256,
      kmsKeyVersion: r.kmsKeyVersion,
      sizeBytes: r.sizeBytes,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
    }));
  }

  public async createSnapshot(
    label: string,
    actor: { id: string; email: string; ip?: string }
  ): Promise<BackupSummary> {
    const id = `bkp_${crypto.randomBytes(8).toString('hex')}`;
    const now = new Date();
    const createdAt = now.toISOString();
    const exported = await this.store.repos.security.exportBackupTables();

    const snapshot: SnapshotPayload = {
      schemaVersion: '2.0',
      createdAt,
      ...exported,
    };

    const rawJson = JSON.stringify(snapshot);
    const checksumSha256 = sha256Hex(rawJson);
    const { ciphertext, keyVersion } = await this.kms.encrypt(rawJson);
    const sizeBytes = Buffer.byteLength(ciphertext, 'utf8');
    const cleanLabel = label.trim() || `Snapshot ${createdAt.slice(0, 16)}`;

    await this.store.repos.security.createBackup({
      id,
      label: cleanLabel,
      checksumSha256,
      kmsKeyVersion: keyVersion,
      sizeBytes,
      payloadCiphertext: ciphertext,
      createdBy: actor.email,
      createdAt: now,
    });

    await this.store.appendAudit({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'BACKUP_CREATED',
      resourceType: 'backup',
      resourceId: id,
      details: { checksumSha256, sizeBytes, kmsKeyVersion: keyVersion, schemaVersion: snapshot.schemaVersion },
      ipAddress: actor.ip,
    });

    return {
      id,
      label: cleanLabel,
      checksumSha256,
      kmsKeyVersion: keyVersion,
      sizeBytes,
      createdBy: actor.email,
      createdAt,
    };
  }

  public async verifySnapshot(backupId: string): Promise<{
    valid: boolean;
    checksumSha256: string;
    computedSha256: string;
    counts: { jobs: number; secrets: number; webhooks: number; dependencies: number };
  }> {
    const row = await this.store.repos.security.getBackupById(backupId);
    if (!row) {
      throw new Error('Backup snapshot not found');
    }

    const decrypted = await this.kms.decrypt(row.payloadCiphertext);
    const computedSha256 = sha256Hex(decrypted);
    const parsed = JSON.parse(decrypted) as SnapshotPayload;

    return {
      valid: computedSha256 === row.checksumSha256,
      checksumSha256: row.checksumSha256,
      computedSha256,
      counts: {
        jobs: parsed.jobs?.length ?? 0,
        secrets: parsed.secretsVault?.length ?? 0,
        webhooks: parsed.webhooks?.length ?? 0,
        dependencies: parsed.jobDependencies?.length ?? 0,
      },
    };
  }

  /**
   * Transactionally restores an encrypted backup snapshot after strictly verifying its SHA-256 checksum.
   * Restores roles, settings, allowed mounts, jobs, versions, DAG dependencies, secrets vault, and webhooks
   * without breaking active users/sessions or audit chain history.
   */
  public async restoreSnapshot(
    backupId: string,
    actor: { id: string; email: string; ip?: string }
  ): Promise<BackupRestoreResult> {
    const row = await this.store.repos.security.getBackupById(backupId);
    if (!row) {
      throw new Error('Backup snapshot not found');
    }

    const decrypted = await this.kms.decrypt(row.payloadCiphertext);
    const computedSha256 = sha256Hex(decrypted);
    if (computedSha256 !== row.checksumSha256) {
      throw new Error('Backup integrity check failed: SHA-256 checksum mismatch (restore aborted)');
    }

    const parsed = JSON.parse(decrypted) as SnapshotPayload;
    const restoredAtDate = new Date();
    const restoredAt = restoredAtDate.toISOString();

    const jobs = Array.isArray(parsed.jobs) ? parsed.jobs : [];
    const jobVersions = Array.isArray(parsed.jobVersions) ? parsed.jobVersions : [];
    const jobDependencies = Array.isArray(parsed.jobDependencies) ? parsed.jobDependencies : [];
    const secrets = Array.isArray(parsed.secretsVault) ? parsed.secretsVault : [];
    const webhooks = Array.isArray(parsed.webhooks) ? parsed.webhooks : [];
    const roles = Array.isArray(parsed.roles) ? parsed.roles : [];
    const settings = Array.isArray(parsed.systemSettings) ? parsed.systemSettings : [];
    const mounts = Array.isArray(parsed.allowedMounts) ? parsed.allowedMounts : [];

    await this.store.repos.security.restoreBackupTables({
      backupId: row.id,
      label: row.label,
      checksumSha256: row.checksumSha256,
      restoredAt: restoredAtDate,
      actor,
      roles,
      jobs,
      jobVersions,
      jobDependencies,
      secrets,
      webhooks,
      settings,
      allowedMounts: parsed.allowedMounts ? mounts : undefined,
    });

    return {
      backupId: row.id,
      restoredAt,
      checksumSha256: row.checksumSha256,
      counts: {
        jobs: jobs.length,
        jobVersions: jobVersions.length,
        jobDependencies: jobDependencies.length,
        secrets: secrets.length,
        webhooks: webhooks.length,
        allowedMounts: mounts.length,
        settings: settings.length,
      },
    };
  }
}
