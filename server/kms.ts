import crypto from 'node:crypto';
import { decryptAes256Gcm, deriveVersionedKey, encryptAes256Gcm } from './crypto.js';
import type { ControlPlaneDb } from './db.js';

export interface KmsKeyInfo {
  version: number;
  status: 'ACTIVE' | 'RETIRED';
  createdAt: string;
  rotatedAt: string | null;
}

export class KmsService {
  constructor(private readonly store: ControlPlaneDb) {}

  public listKeys(): KmsKeyInfo[] {
    const rows = this.store.db
      .prepare('SELECT version, status, created_at, rotated_at FROM kms_keys ORDER BY version DESC')
      .all() as Array<{ version: number; status: string; created_at: string; rotated_at: string | null }>;
    return rows.map((r) => ({
      version: r.version,
      status: r.status as 'ACTIVE' | 'RETIRED',
      createdAt: r.created_at,
      rotatedAt: r.rotated_at,
    }));
  }

  public getActiveKey(): { version: number; key: Buffer } {
    const row = this.store.db
      .prepare('SELECT version, salt_hex FROM kms_keys WHERE status = ? ORDER BY version DESC LIMIT 1')
      .get('ACTIVE') as { version: number; salt_hex: string } | undefined;
    if (!row) {
      throw new Error('No active KMS key found');
    }
    return {
      version: row.version,
      key: deriveVersionedKey(this.store.kmsConfig.masterKey, row.version, row.salt_hex),
    };
  }

  public getKeyByVersion(version: number): Buffer {
    const row = this.store.db
      .prepare('SELECT version, salt_hex FROM kms_keys WHERE version = ?')
      .get(version) as { version: number; salt_hex: string } | undefined;
    if (!row) {
      throw new Error(`KMS key version v${version} not found`);
    }
    return deriveVersionedKey(this.store.kmsConfig.masterKey, row.version, row.salt_hex);
  }

  public encrypt(plaintext: string): { ciphertext: string; keyVersion: number } {
    const active = this.getActiveKey();
    return {
      ciphertext: encryptAes256Gcm(plaintext, active.key, active.version),
      keyVersion: active.version,
    };
  }

  public decrypt(ciphertext: string): string {
    return decryptAes256Gcm(ciphertext, (version) => this.getKeyByVersion(version));
  }

  /**
   * Zero-downtime atomic master key rotation:
   * 1. Generates a new key version with fresh cryptographic salt.
   * 2. Re-encrypts all secrets in `secrets_vault`, signing secrets in `webhooks`, and encrypted snapshots in `backups`.
   * 3. Retires previous active key versions within a single immediate SQLite transaction.
   */
  public rotateKeys(actor: { id: string; email: string; ip?: string }): {
    newVersion: number;
    reencryptedSecrets: number;
    reencryptedWebhooks: number;
    reencryptedBackups: number;
  } {
    const now = new Date().toISOString();
    const current = this.getActiveKey();
    const nextVersion = current.version + 1;
    const nextSaltHex = crypto.randomBytes(16).toString('hex');
    const nextKey = deriveVersionedKey(this.store.kmsConfig.masterKey, nextVersion, nextSaltHex);

    const secrets = this.store.db
      .prepare('SELECT id, ciphertext FROM secrets_vault')
      .all() as Array<{ id: string; ciphertext: string }>;
    const webhooks = this.store.db
      .prepare('SELECT id, secret_ciphertext FROM webhooks')
      .all() as Array<{ id: string; secret_ciphertext: string }>;
    const backups = this.store.db
      .prepare('SELECT id, payload_ciphertext FROM backups')
      .all() as Array<{ id: string; payload_ciphertext: string }>;

    const updatedSecrets: Array<{ id: string; ciphertext: string }> = [];
    for (const s of secrets) {
      try {
        const plain = this.decrypt(s.ciphertext);
        updatedSecrets.push({ id: s.id, ciphertext: encryptAes256Gcm(plain, nextKey, nextVersion) });
      } catch {
        if (process.env.NODE_ENV === 'production') {
          throw new Error(`Failed to decrypt secret ${s.id} during KMS rotation`);
        }
      }
    }

    const updatedWebhooks: Array<{ id: string; ciphertext: string }> = [];
    for (const w of webhooks) {
      try {
        const plain = this.decrypt(w.secret_ciphertext);
        updatedWebhooks.push({ id: w.id, ciphertext: encryptAes256Gcm(plain, nextKey, nextVersion) });
      } catch {
        if (process.env.NODE_ENV === 'production') {
          throw new Error(`Failed to decrypt webhook ${w.id} during KMS rotation`);
        }
      }
    }

    const updatedBackups: Array<{ id: string; ciphertext: string; sizeBytes: number }> = [];
    for (const b of backups) {
      try {
        const plain = this.decrypt(b.payload_ciphertext);
        const ciphertext = encryptAes256Gcm(plain, nextKey, nextVersion);
        updatedBackups.push({
          id: b.id,
          ciphertext,
          sizeBytes: Buffer.byteLength(ciphertext, 'utf8'),
        });
      } catch {
        if (process.env.NODE_ENV === 'production') {
          throw new Error(`Failed to decrypt backup ${b.id} during KMS rotation`);
        }
      }
    }

    this.store.runInImmediateTransaction(() => {
      this.store.db
        .prepare('UPDATE kms_keys SET status = ?, rotated_at = ? WHERE status = ?')
        .run('RETIRED', now, 'ACTIVE');
      this.store.db
        .prepare('INSERT INTO kms_keys (version, salt_hex, status, created_at) VALUES (?, ?, ?, ?)')
        .run(nextVersion, nextSaltHex, 'ACTIVE', now);

      const updSec = this.store.db.prepare(
        'UPDATE secrets_vault SET ciphertext = ?, kms_key_version = ?, updated_at = ? WHERE id = ?'
      );
      for (const s of updatedSecrets) {
        updSec.run(s.ciphertext, nextVersion, now, s.id);
      }

      const updWh = this.store.db.prepare(
        'UPDATE webhooks SET secret_ciphertext = ?, kms_key_version = ?, updated_at = ? WHERE id = ?'
      );
      for (const w of updatedWebhooks) {
        updWh.run(w.ciphertext, nextVersion, now, w.id);
      }

      const updBkp = this.store.db.prepare(
        'UPDATE backups SET payload_ciphertext = ?, kms_key_version = ?, size_bytes = ? WHERE id = ?'
      );
      for (const b of updatedBackups) {
        updBkp.run(b.ciphertext, nextVersion, b.sizeBytes, b.id);
      }

      this.store.appendAudit({
        actorId: actor.id,
        actorEmail: actor.email,
        action: 'KMS_KEY_ROTATED',
        resourceType: 'kms_key',
        resourceId: `v${nextVersion}`,
        details: {
          previousVersion: current.version,
          newVersion: nextVersion,
          reencryptedSecrets: updatedSecrets.length,
          reencryptedWebhooks: updatedWebhooks.length,
          reencryptedBackups: updatedBackups.length,
        },
        ipAddress: actor.ip,
      });
    });

    return {
      newVersion: nextVersion,
      reencryptedSecrets: updatedSecrets.length,
      reencryptedWebhooks: updatedWebhooks.length,
      reencryptedBackups: updatedBackups.length,
    };
  }
}
