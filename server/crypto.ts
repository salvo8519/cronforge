import crypto from 'node:crypto';

export const SECRET_MASK_SENTINEL = '••••••••••••';
export const REDACTED_MARKER = '***REDACTED***';

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function hmacSha256Hex(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

export function generateSecureToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hashHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Derive a deterministic 32-byte AES key for a given master key and key version
 * using HKDF-SHA256 so each rotated KMS version uses distinct cryptographic material.
 */
export function deriveVersionedKey(masterKey: Buffer, keyVersion: number, saltHex: string): Buffer {
  const raw = crypto.hkdfSync(
    'sha256',
    masterKey,
    Buffer.from(saltHex, 'hex'),
    Buffer.from(`cronforge-kms-v${keyVersion}`, 'utf8'),
    32
  );
  return Buffer.from(raw);
}

/**
 * Authenticated AES-256-GCM encryption with versioned envelope:
 * `v{version}:{iv_b64}:{tag_b64}:{ciphertext_b64}`
 */
export function encryptAes256Gcm(plaintext: string, key: Buffer, keyVersion: number): string {
  if (key.length !== 32) {
    throw new Error('AES-256-GCM requires a 32-byte key');
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v${keyVersion}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function parseEncryptedEnvelope(ciphertext: string): {
  keyVersion: number;
  iv: Buffer;
  tag: Buffer;
  payload: Buffer;
} {
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || !parts[0].startsWith('v')) {
    throw new Error('Invalid encrypted envelope format');
  }
  const keyVersion = Number.parseInt(parts[0].slice(1), 10);
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    throw new Error('Invalid key version in encrypted envelope');
  }
  return {
    keyVersion,
    iv: Buffer.from(parts[1], 'base64'),
    tag: Buffer.from(parts[2], 'base64'),
    payload: Buffer.from(parts[3], 'base64'),
  };
}

export function decryptAes256Gcm(ciphertext: string, getKeyForVersion: (version: number) => Buffer): string {
  const { keyVersion, iv, tag, payload } = parseEncryptedEnvelope(ciphertext);
  const key = getKeyForVersion(keyVersion);
  if (key.length !== 32) {
    throw new Error(`Invalid key length for KMS version v${keyVersion}`);
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(payload), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Redacts all secret values from a log line without regex-injection risk.
 */
export function redactSecrets(input: string, secretValues: string[]): string {
  if (!input || secretValues.length === 0) return input;
  // Sort longest first so shorter substrings do not partially mask longer secrets
  const ordered = [...new Set(secretValues.filter((v) => typeof v === 'string' && v.length >= 4))].sort(
    (a, b) => b.length - a.length
  );
  let output = input;
  for (const secret of ordered) {
    if (output.includes(secret)) {
      output = output.split(secret).join(REDACTED_MARKER);
    }
  }
  return output;
}

export function computeAuditRecordHash(
  prevHash: string,
  payload: {
    ts: string;
    actorId: string;
    actorEmail: string;
    action: string;
    resourceType: string;
    resourceId: string;
    detailsJson: string;
    ipAddress: string;
  }
): string {
  const canonical = [
    prevHash,
    payload.ts,
    payload.actorId,
    payload.actorEmail,
    payload.action,
    payload.resourceType,
    payload.resourceId,
    payload.detailsJson,
    payload.ipAddress,
  ].join('|');
  return sha256Hex(canonical);
}
