import crypto from 'node:crypto';
import type { TLSSocket } from 'node:tls';
import type { Request } from 'express';
import type { ControlPlaneDb } from './db.js';
import type { KmsService } from './kms.js';
import { logger } from './logger.js';
import type { AgentMtlsPolicyConfig, AgentSigningKeyInfo } from './types.js';

interface StoredEd25519Keypair {
  publicKeyId: string;
  publicKeyPem: string;
  privateKeyCiphertext: string;
  createdAt: string;
}

export const DEFAULT_AGENT_MTLS_POLICY: AgentMtlsPolicyConfig = {
  mode: 'off',
  trustedCaPem: '',
  allowedFingerprints: [],
  trustProxyHeader: false,
  proxyCertHeader: 'x-ssl-client-cert-sha256',
};

export function computePublicKeyId(publicKeyPem: string): string {
  return crypto
    .createHash('sha256')
    .update(publicKeyPem.trim(), 'utf8')
    .digest('hex')
    .slice(0, 16);
}

/**
 * Pure offline Ed25519 signature verifier usable by both Control Plane and on-prem Agents
 * without needing any shared symmetric secret.
 */
export function verifyEd25519SignatureOffline(
  canonicalPayload: string,
  signatureBase64: string,
  publicKeyPem: string
): boolean {
  try {
    const pubKey = crypto.createPublicKey(publicKeyPem);
    const sigBuf = Buffer.from(signatureBase64.trim(), 'base64');
    if (sigBuf.length !== 64) return false;
    return crypto.verify(null, Buffer.from(canonicalPayload, 'utf8'), pubKey, sigBuf);
  } catch {
    return false;
  }
}

export function normalizeCertFingerprint(raw: string): string | null {
  const clean = raw.trim().replace(/^sha256:/i, '').replace(/:/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) return null;
  return clean;
}

/**
 * Extracts a client certificate SHA-256 fingerprint either from the native Node TLS socket
 * (`socket.getPeerCertificate()`) or, when explicitly opted-in, from a trusted reverse proxy header.
 */
export function extractClientCertFingerprint(
  req: Request,
  policy: AgentMtlsPolicyConfig
): { fingerprint: string | null; verifiedByTlsSocket: boolean; source: 'tls-socket' | 'proxy-header' | 'none' } {
  const tlsSock = req.socket as Partial<TLSSocket>;
  if (typeof tlsSock.getPeerCertificate === 'function') {
    try {
      const cert = tlsSock.getPeerCertificate(false);
      if (cert && typeof cert.fingerprint256 === 'string' && cert.fingerprint256.length > 0) {
        const normalized = normalizeCertFingerprint(cert.fingerprint256);
        if (normalized) {
          return {
            fingerprint: normalized,
            verifiedByTlsSocket: Boolean(tlsSock.authorized),
            source: 'tls-socket',
          };
        }
      }
    } catch {
      // Non-TLS socket does not carry a peer certificate
    }
  }

  if (policy.trustProxyHeader) {
    const headerName = (policy.proxyCertHeader || 'x-ssl-client-cert-sha256').toLowerCase();
    const rawHeader = req.headers[headerName];
    const value = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (typeof value === 'string' && value.trim()) {
      const normalized = normalizeCertFingerprint(value);
      if (normalized) {
        return {
          fingerprint: normalized,
          verifiedByTlsSocket: true,
          source: 'proxy-header',
        };
      }
    }
  }

  return { fingerprint: null, verifiedByTlsSocket: false, source: 'none' };
}

export class Ed25519ReleaseSigner {
  private cachedPrivateKey: crypto.KeyObject | null = null;
  private cachedInfo: AgentSigningKeyInfo | null = null;

  constructor(
    private readonly store: ControlPlaneDb,
    private readonly kms: KmsService
  ) {}

  public async init(): Promise<AgentSigningKeyInfo> {
    const loaded = await this.ensureKeypairLoaded();
    return loaded.info;
  }

  private async ensureKeypairLoaded(): Promise<{ privateKey: crypto.KeyObject; info: AgentSigningKeyInfo }> {
    if (this.cachedPrivateKey && this.cachedInfo) {
      return { privateKey: this.cachedPrivateKey, info: this.cachedInfo };
    }

    const envPrivPem = process.env.CRONFORGE_RELEASE_SIGNING_PRIVATE_KEY_PEM?.trim();
    if (envPrivPem) {
      const normalizedPem = envPrivPem.replace(/\\n/g, '\n');
      const privateKey = crypto.createPrivateKey(normalizedPem);
      const publicKeyPem = crypto
        .createPublicKey(privateKey)
        .export({ type: 'spki', format: 'pem' })
        .toString();
      const info: AgentSigningKeyInfo = {
        publicKeyId: computePublicKeyId(publicKeyPem),
        publicKeyPem,
        algorithm: 'Ed25519',
        source: 'env',
        createdAt: new Date().toISOString(),
      };
      this.cachedPrivateKey = privateKey;
      this.cachedInfo = info;
      return { privateKey, info };
    }

    const stored = await this.store.getSetting<StoredEd25519Keypair | null>('agent_ed25519_keypair', null);
    if (stored?.privateKeyCiphertext && stored?.publicKeyPem) {
      try {
        const privPem = await this.kms.decrypt(stored.privateKeyCiphertext);
        const privateKey = crypto.createPrivateKey(privPem);
        const info: AgentSigningKeyInfo = {
          publicKeyId: stored.publicKeyId || computePublicKeyId(stored.publicKeyPem),
          publicKeyPem: stored.publicKeyPem,
          algorithm: 'Ed25519',
          source: 'kms-vault',
          createdAt: stored.createdAt,
        };
        this.cachedPrivateKey = privateKey;
        this.cachedInfo = info;
        return { privateKey, info };
      } catch (err) {
        if (this.store.kmsConfig.isEphemeralDevKey && process.env.NODE_ENV !== 'production') {
          logger.info(
            { reason: err instanceof Error ? err.message : String(err) },
            'Stored Ed25519 signing key did not match current dev KMS key; regenerating'
          );
        } else {
          logger.warn({ err }, 'Stored Ed25519 signing key could not be decrypted with current KMS key; regenerating');
        }
      }
    }

    return this.generateAndStoreKeypair();
  }

  private async generateAndStoreKeypair(): Promise<{ privateKey: crypto.KeyObject; info: AgentSigningKeyInfo }> {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const publicKeyId = computePublicKeyId(publicKeyPem);
    const createdAt = new Date().toISOString();
    const { ciphertext } = await this.kms.encrypt(privateKeyPem);

    const record: StoredEd25519Keypair = {
      publicKeyId,
      publicKeyPem,
      privateKeyCiphertext: ciphertext,
      createdAt,
    };
    await this.store.setSetting('agent_ed25519_keypair', record);

    const info: AgentSigningKeyInfo = {
      publicKeyId,
      publicKeyPem,
      algorithm: 'Ed25519',
      source: 'kms-vault',
      createdAt,
    };
    this.cachedPrivateKey = privateKey;
    this.cachedInfo = info;
    return { privateKey, info };
  }

  public async getPublicKeyInfo(): Promise<AgentSigningKeyInfo> {
    return (await this.ensureKeypairLoaded()).info;
  }

  public async signCanonicalPayload(canonical: string): Promise<{ signatureBase64: string; publicKeyId: string }> {
    const { privateKey, info } = await this.ensureKeypairLoaded();
    const sig = crypto.sign(null, Buffer.from(canonical, 'utf8'), privateKey);
    return {
      signatureBase64: sig.toString('base64'),
      publicKeyId: info.publicKeyId,
    };
  }

  public async verifySignature(canonical: string, signatureBase64: string): Promise<boolean> {
    const { info } = await this.ensureKeypairLoaded();
    return verifyEd25519SignatureOffline(canonical, signatureBase64, info.publicKeyPem);
  }

  public async rotateKeypair(): Promise<AgentSigningKeyInfo> {
    if (process.env.CRONFORGE_RELEASE_SIGNING_PRIVATE_KEY_PEM?.trim()) {
      throw new Error(
        'Cannot rotate Ed25519 signing key while CRONFORGE_RELEASE_SIGNING_PRIVATE_KEY_PEM is injected externally via environment'
      );
    }
    this.cachedPrivateKey = null;
    this.cachedInfo = null;
    return (await this.generateAndStoreKeypair()).info;
  }
}
