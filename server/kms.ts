import crypto from 'node:crypto';
import { decryptAes256Gcm, deriveVersionedKey, encryptAes256Gcm } from './crypto.js';
import type { ControlPlaneDb } from './db.js';
import { logger } from './logger.js';

export interface KmsKeyInfo {
  version: number;
  status: 'ACTIVE' | 'RETIRED';
  createdAt: string;
  rotatedAt: string | null;
}

export class KmsService {
  constructor(private readonly store: ControlPlaneDb) {}

  public async listKeys(): Promise<KmsKeyInfo[]> {
    const rows = await this.store.repos.security.listKmsKeys();
    return rows.map((r) => ({
      version: r.version,
      status: r.status as 'ACTIVE' | 'RETIRED',
      createdAt: r.createdAt,
      rotatedAt: r.rotatedAt,
    }));
  }

  public async getActiveKey(): Promise<{ version: number; key: Buffer }> {
    const row = await this.store.repos.security.getActiveKmsKey();
    if (!row) {
      throw new Error('No active KMS key found');
    }
    return {
      version: row.version,
      key: deriveVersionedKey(this.store.kmsConfig.masterKey, row.version, row.saltHex),
    };
  }

  public async getKeyByVersion(version: number): Promise<Buffer> {
    const row = await this.store.repos.security.getKmsKeyByVersion(version);
    if (!row) {
      throw new Error(`KMS key version v${version} not found`);
    }
    return deriveVersionedKey(this.store.kmsConfig.masterKey, row.version, row.saltHex);
  }

  public async encrypt(plaintext: string): Promise<{ ciphertext: string; keyVersion: number }> {
    const active = await this.getActiveKey();
    return {
      ciphertext: encryptAes256Gcm(plaintext, active.key, active.version),
      keyVersion: active.version,
    };
  }

  public async decrypt(ciphertext: string): Promise<string> {
    const match = /^v(\d+):/.exec(ciphertext);
    if (!match) {
      throw new Error('Invalid ciphertext format (missing key version prefix)');
    }
    const version = Number(match[1]);
    const key = await this.getKeyByVersion(version);
    return decryptAes256Gcm(ciphertext, () => key);
  }

  /**
   * Zero-downtime atomic master key rotation:
   * 1. Generates a new key version with fresh cryptographic salt.
   * 2. Re-encrypts all secrets in `secrets_vault`, signing secrets in `webhooks`, and encrypted snapshots in `backups`.
   * 3. Retires previous active key versions + records KMS_KEY_ROTATED audit atomically in one PostgreSQL transaction.
   */
  public async rotateKeys(actor: { id: string; email: string; ip?: string }): Promise<{
    newVersion: number;
    reencryptedSecrets: number;
    reencryptedWebhooks: number;
    reencryptedBackups: number;
  }> {
    const now = new Date();
    const current = await this.getActiveKey();
    const nextVersion = current.version + 1;
    const nextSaltHex = crypto.randomBytes(16).toString('hex');
    const nextKey = deriveVersionedKey(this.store.kmsConfig.masterKey, nextVersion, nextSaltHex);

    const [secrets, webhooksList, backupsList] = await Promise.all([
      this.store.repos.security.listSecrets(),
      this.store.repos.operations.listWebhooks(),
      this.store.repos.security.listBackups(),
    ]);

    const updatedSecrets: Array<{ id: string; ciphertext: string }> = [];
    for (const s of secrets) {
      try {
        const plain = await this.decrypt(s.ciphertext);
        updatedSecrets.push({ id: s.id, ciphertext: encryptAes256Gcm(plain, nextKey, nextVersion) });
      } catch (err) {
        if (process.env.NODE_ENV === 'production') {
          throw new Error(`Failed to decrypt secret ${s.id} during KMS rotation`);
        }
        logger.debug({ err, secretId: s.id }, 'Skipped unreadable dev-ephemeral secret during KMS rotation');
      }
    }

    const updatedWebhooks: Array<{ id: string; ciphertext: string }> = [];
    for (const w of webhooksList) {
      try {
        const plain = await this.decrypt(w.secretCiphertext);
        updatedWebhooks.push({ id: w.id, ciphertext: encryptAes256Gcm(plain, nextKey, nextVersion) });
      } catch (err) {
        if (process.env.NODE_ENV === 'production') {
          throw new Error(`Failed to decrypt webhook ${w.id} during KMS rotation`);
        }
        logger.debug({ err, webhookId: w.id }, 'Skipped unreadable dev-ephemeral webhook secret during KMS rotation');
      }
    }

    const updatedBackups: Array<{ id: string; ciphertext: string; sizeBytes: number }> = [];
    for (const b of backupsList) {
      try {
        const plain = await this.decrypt(b.payloadCiphertext);
        const ciphertext = encryptAes256Gcm(plain, nextKey, nextVersion);
        updatedBackups.push({
          id: b.id,
          ciphertext,
          sizeBytes: Buffer.byteLength(ciphertext, 'utf8'),
        });
      } catch (err) {
        if (process.env.NODE_ENV === 'production') {
          throw new Error(`Failed to decrypt backup ${b.id} during KMS rotation`);
        }
        logger.debug({ err, backupId: b.id }, 'Skipped unreadable dev-ephemeral backup during KMS rotation');
      }
    }

    await this.store.repos.security.commitKmsRotation({
      nextVersion,
      nextSaltHex,
      now,
      updatedSecrets,
      updatedWebhooks,
      updatedBackups,
      audit: {
        actorId: actor.id,
        actorEmail: actor.email,
        previousVersion: current.version,
        ipAddress: actor.ip,
      },
    });

    return {
      newVersion: nextVersion,
      reencryptedSecrets: updatedSecrets.length,
      reencryptedWebhooks: updatedWebhooks.length,
      reencryptedBackups: updatedBackups.length,
    };
  }
}
