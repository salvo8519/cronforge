import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type { ControlPlaneDb } from './db.js';
import type { KmsService } from './kms.js';
import { logger } from './logger.js';
import { assertNoCloudMetadataHostAsync, isCloudMetadataIp } from './security.js';
import type { GarageStorageConfig, GarageStorageTestResult, RunLogEntry } from './types.js';

interface StoredGarageConfig {
  enabled: boolean;
  endpoint: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  accessKeyId: string;
  secretKeyCiphertext: string;
  offloadLineThreshold: number;
  offloadByteThreshold: number;
  prefix: string;
}

const DEFAULT_STORED_GARAGE: StoredGarageConfig = {
  enabled: false,
  endpoint: process.env.GARAGE_S3_ENDPOINT || 'http://127.0.0.1:3900',
  region: process.env.GARAGE_S3_REGION || 'garage',
  bucket: process.env.GARAGE_S3_BUCKET || 'cronforge-logs',
  forcePathStyle: true,
  accessKeyId: process.env.GARAGE_S3_ACCESS_KEY || '',
  secretKeyCiphertext: '',
  offloadLineThreshold: 500,
  offloadByteThreshold: 65_536,
  prefix: 'runs',
};

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256HexBuf(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function encodeS3Path(rawPath: string): string {
  return rawPath
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
}

/**
 * Validates Garage S3 endpoint URLs: allows http/https for on-prem/internal Garage clusters
 * while strictly blocking cloud link-local metadata endpoints (including IPv4-mapped IPv6).
 */
export function assertSafeGarageEndpoint(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid Garage S3 endpoint URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Garage S3 endpoint must use http:// or https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Garage S3 endpoint URL must not embed credentials');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (
    !host ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === 'metadata' ||
    host === 'instance-data' ||
    isCloudMetadataIp(host)
  ) {
    throw new Error('Blocked link-local cloud metadata host for Garage S3 endpoint');
  }
  return parsed;
}

export async function assertSafeGarageEndpointAsync(rawUrl: string): Promise<URL> {
  const parsed = assertSafeGarageEndpoint(rawUrl);
  await assertNoCloudMetadataHostAsync(parsed.hostname);
  return parsed;
}

/**
 * Produces AWS Signature Version 4 headers for S3-compatible path-style requests (Garage / S3).
 */
export function signAwsV4Request(params: {
  method: 'GET' | 'PUT' | 'DELETE' | 'HEAD';
  endpoint: string;
  bucket: string;
  objectKey: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  body?: Buffer;
  contentType?: string;
  contentEncoding?: string;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const base = assertSafeGarageEndpoint(params.endpoint);
  const now = params.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);

  const cleanKey = params.objectKey.replace(/^\/+/, '');
  const basePath = base.pathname.replace(/\/+$/, '');
  const canonicalPath = params.forcePathStyle
    ? encodeS3Path(`${basePath}/${params.bucket}/${cleanKey}`)
    : encodeS3Path(`${basePath}/${cleanKey}`);

  const hostHeader = params.forcePathStyle ? base.host : `${params.bucket}.${base.host}`;
  const fullUrl = `${base.protocol}//${hostHeader}${canonicalPath}`;

  const payload = params.body ?? Buffer.alloc(0);
  const payloadHash = sha256HexBuf(payload);

  const headersToSign: Record<string, string> = {
    host: hostHeader,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.contentType) {
    headersToSign['content-type'] = params.contentType;
  }
  if (params.contentEncoding) {
    headersToSign['content-encoding'] = params.contentEncoding;
  }

  const sortedKeys = Object.keys(headersToSign).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headersToSign[k].trim()}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    params.method,
    canonicalPath,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256HexBuf(canonicalRequest),
  ].join('\n');

  const kDate = hmac(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, params.region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const outHeaders: Record<string, string> = {
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    Authorization: authorization,
  };
  if (params.contentType) outHeaders['content-type'] = params.contentType;
  if (params.contentEncoding) outHeaders['content-encoding'] = params.contentEncoding;

  return { url: fullUrl, headers: outHeaders };
}

/**
 * Generates a short-lived AWS Signature Version 4 Pre-Signed GET URL for controlled direct
 * artifact download from Deuxfleurs Garage S3 without ever exposing S3 credentials to callers.
 */
export function signAwsV4PresignedGetUrl(params: {
  endpoint: string;
  bucket: string;
  objectKey: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  expiresInSeconds?: number;
  downloadFileName?: string;
  now?: Date;
}): { url: string; expiresAt: string; expiresInSeconds: number } {
  const base = assertSafeGarageEndpoint(params.endpoint);
  const now = params.now ?? new Date();
  const expiresInSeconds = Math.min(3600, Math.max(30, Math.round(params.expiresInSeconds ?? 300)));
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);

  const cleanKey = params.objectKey.replace(/^\/+/, '');
  const basePath = base.pathname.replace(/\/+$/, '');
  const canonicalPath = params.forcePathStyle
    ? encodeS3Path(`${basePath}/${params.bucket}/${cleanKey}`)
    : encodeS3Path(`${basePath}/${cleanKey}`);

  const hostHeader = params.forcePathStyle ? base.host : `${params.bucket}.${base.host}`;
  const credentialScope = `${dateStamp}/${params.region}/s3/aws4_request`;

  const queryParams: Array<[string, string]> = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${params.accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresInSeconds)],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  if (params.downloadFileName) {
    const safeName = params.downloadFileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    queryParams.push(['response-content-disposition', `attachment; filename="${safeName}"`]);
  }
  queryParams.sort((a, b) => a[0].localeCompare(b[0]));

  const encodeQueryVal = (v: string) =>
    encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const canonicalQuery = queryParams.map(([k, v]) => `${encodeQueryVal(k)}=${encodeQueryVal(v)}`).join('&');

  const canonicalRequest = [
    'GET',
    canonicalPath,
    canonicalQuery,
    `host:${hostHeader}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256HexBuf(canonicalRequest),
  ].join('\n');

  const kDate = hmac(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, params.region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const url = `${base.protocol}//${hostHeader}${canonicalPath}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  const expiresAt = new Date(now.getTime() + expiresInSeconds * 1000).toISOString();
  return { url, expiresAt, expiresInSeconds };
}

/**
 * Deuxfleurs Garage S3-compatible object storage service for high-volume run logs and XCom artifacts.
 * Uses path-style addressing (`forcePathStyle: true`) and region `garage` by default, with credentials
 * encrypted at rest in CronForge KMS.
 */
export class GarageStorageService {
  private offloadedRunCount = 0;
  private offloadedBytesTotal = 0;
  private cachedStored: StoredGarageConfig = { ...DEFAULT_STORED_GARAGE };
  private cachedSecretKey = process.env.GARAGE_S3_SECRET_KEY?.trim() || '';

  constructor(
    private readonly store: ControlPlaneDb,
    private readonly kms: KmsService
  ) {}

  public async init(): Promise<void> {
    await this.loadStored();
  }

  private async loadStored(): Promise<{ stored: StoredGarageConfig; secretAccessKey: string }> {
    const saved = await this.store.getSetting<Partial<StoredGarageConfig>>('garage_storage', {});
    const stored: StoredGarageConfig = {
      ...DEFAULT_STORED_GARAGE,
      ...saved,
      forcePathStyle: saved.forcePathStyle !== undefined ? Boolean(saved.forcePathStyle) : true,
      region: (saved.region || DEFAULT_STORED_GARAGE.region || 'garage').trim(),
      bucket: (saved.bucket || DEFAULT_STORED_GARAGE.bucket || 'cronforge-logs').trim(),
      prefix: (saved.prefix ?? DEFAULT_STORED_GARAGE.prefix).replace(/^\/+|\/+$/g, ''),
    };

    let secretAccessKey = process.env.GARAGE_S3_SECRET_KEY?.trim() || '';
    if (stored.secretKeyCiphertext) {
      try {
        secretAccessKey = await this.kms.decrypt(stored.secretKeyCiphertext);
      } catch (err) {
        logger.debug({ err }, 'Could not decrypt stored Garage S3 secret key; falling back to env');
      }
    }

    this.cachedStored = stored;
    this.cachedSecretKey = secretAccessKey;
    return { stored, secretAccessKey };
  }

  public getPublicConfig(): GarageStorageConfig {
    const stored = this.cachedStored;
    const hasSecretKey = Boolean(stored.secretKeyCiphertext || process.env.GARAGE_S3_SECRET_KEY?.trim());
    return {
      enabled: Boolean(stored.enabled),
      endpoint: stored.endpoint,
      region: stored.region,
      bucket: stored.bucket,
      forcePathStyle: stored.forcePathStyle,
      accessKeyId: stored.accessKeyId,
      hasSecretKey,
      offloadLineThreshold: stored.offloadLineThreshold,
      offloadByteThreshold: stored.offloadByteThreshold,
      prefix: stored.prefix,
    };
  }

  public async getPublicConfigFresh(): Promise<GarageStorageConfig> {
    await this.loadStored();
    return this.getPublicConfig();
  }

  public getMetrics(): { offloadedRunCount: number; offloadedBytesTotal: number } {
    return {
      offloadedRunCount: this.offloadedRunCount,
      offloadedBytesTotal: this.offloadedBytesTotal,
    };
  }

  public async updateConfig(input: {
    enabled: boolean;
    endpoint: string;
    region: string;
    bucket: string;
    forcePathStyle: boolean;
    accessKeyId: string;
    secretAccessKey?: string;
    offloadLineThreshold: number;
    offloadByteThreshold: number;
    prefix: string;
  }): Promise<GarageStorageConfig> {
    assertSafeGarageEndpoint(input.endpoint);
    const { stored: current } = await this.loadStored();
    let secretKeyCiphertext = current.secretKeyCiphertext;
    if (input.secretAccessKey && input.secretAccessKey.trim()) {
      secretKeyCiphertext = (await this.kms.encrypt(input.secretAccessKey.trim())).ciphertext;
    }
    const next: StoredGarageConfig = {
      enabled: Boolean(input.enabled),
      endpoint: input.endpoint.trim().replace(/\/+$/, ''),
      region: input.region.trim() || 'garage',
      bucket: input.bucket.trim(),
      forcePathStyle: Boolean(input.forcePathStyle),
      accessKeyId: input.accessKeyId.trim(),
      secretKeyCiphertext,
      offloadLineThreshold: Math.max(50, Math.min(100_000, Math.round(input.offloadLineThreshold))),
      offloadByteThreshold: Math.max(4096, Math.min(50_000_000, Math.round(input.offloadByteThreshold))),
      prefix: input.prefix.trim().replace(/^\/+|\/+$/g, ''),
    };
    await this.store.setSetting('garage_storage', next);
    await this.loadStored();
    return this.getPublicConfig();
  }

  public isReady(): boolean {
    const stored = this.cachedStored;
    return Boolean(
      stored.enabled && stored.endpoint && stored.bucket && stored.accessKeyId && this.cachedSecretKey
    );
  }

  public async isReadyFresh(): Promise<boolean> {
    await this.loadStored();
    return this.isReady();
  }

  public buildObjectKey(runId: string, suffix = 'ndjson.gz'): string {
    const stored = this.cachedStored;
    const safeRunId = runId.replace(/[^a-zA-Z0-9._-]/g, '_');
    const prefix = stored.prefix ? `${stored.prefix}/` : '';
    return `${prefix}${safeRunId}.${suffix}`;
  }

  public async putObject(
    objectKey: string,
    body: Buffer,
    contentType: string,
    contentEncoding?: string
  ): Promise<void> {
    const { stored, secretAccessKey } = await this.loadStored();
    if (!stored.accessKeyId || !secretAccessKey) {
      throw new Error('Garage S3 credentials are not configured');
    }

    await assertSafeGarageEndpointAsync(stored.endpoint);

    const signed = signAwsV4Request({
      method: 'PUT',
      endpoint: stored.endpoint,
      bucket: stored.bucket,
      objectKey,
      region: stored.region,
      accessKeyId: stored.accessKeyId,
      secretAccessKey,
      forcePathStyle: stored.forcePathStyle,
      body,
      contentType,
      contentEncoding,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetch(signed.url, {
        method: 'PUT',
        redirect: 'manual',
        headers: signed.headers,
        body: new Uint8Array(body),
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        throw new Error(`Blocked HTTP redirect (${res.status}) from Garage S3 endpoint`);
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Garage S3 PUT failed (HTTP ${res.status}): ${errText.slice(0, 200)}`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  public async getObject(objectKey: string): Promise<Buffer> {
    const { stored, secretAccessKey } = await this.loadStored();
    if (!stored.accessKeyId || !secretAccessKey) {
      throw new Error('Garage S3 credentials are not configured');
    }

    await assertSafeGarageEndpointAsync(stored.endpoint);

    const signed = signAwsV4Request({
      method: 'GET',
      endpoint: stored.endpoint,
      bucket: stored.bucket,
      objectKey,
      region: stored.region,
      accessKeyId: stored.accessKeyId,
      secretAccessKey,
      forcePathStyle: stored.forcePathStyle,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetch(signed.url, {
        method: 'GET',
        redirect: 'manual',
        headers: signed.headers,
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        throw new Error(`Blocked HTTP redirect (${res.status}) from Garage S3 endpoint`);
      }
      if (!res.ok) {
        throw new Error(`Garage S3 GET failed (HTTP ${res.status})`);
      }
      const arr = await res.arrayBuffer();
      return Buffer.from(arr);
    } finally {
      clearTimeout(timer);
    }
  }

  public async deleteObject(objectKey: string): Promise<void> {
    const { stored, secretAccessKey } = await this.loadStored();
    if (!stored.accessKeyId || !secretAccessKey) return;

    await assertSafeGarageEndpointAsync(stored.endpoint);

    const signed = signAwsV4Request({
      method: 'DELETE',
      endpoint: stored.endpoint,
      bucket: stored.bucket,
      objectKey,
      region: stored.region,
      accessKeyId: stored.accessKeyId,
      secretAccessKey,
      forcePathStyle: stored.forcePathStyle,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const res = await fetch(signed.url, {
        method: 'DELETE',
        redirect: 'manual',
        headers: signed.headers,
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        throw new Error(`Blocked HTTP redirect (${res.status}) from Garage S3 endpoint`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  public async putGzippedRunLogs(
    runId: string,
    logs: RunLogEntry[]
  ): Promise<{ objectKey: string; compressedBytes: number; lineCount: number }> {
    const ndjson = logs
      .map((l) => JSON.stringify({ id: l.id, runId: l.runId, ts: l.ts, stream: l.stream, line: l.line }))
      .join('\n');
    const gz = zlib.gzipSync(Buffer.from(ndjson, 'utf8'), { level: 6 });
    const objectKey = this.buildObjectKey(runId, 'ndjson.gz');
    await this.putObject(objectKey, gz, 'application/x-ndjson', 'gzip');
    this.offloadedRunCount += 1;
    this.offloadedBytesTotal += gz.length;
    return { objectKey, compressedBytes: gz.length, lineCount: logs.length };
  }

  public async getGzippedRunLogs(objectKey: string): Promise<RunLogEntry[]> {
    const raw = await this.getObject(objectKey);
    const buf = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw;
    const text = buf.toString('utf8');
    const out: RunLogEntry[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as RunLogEntry;
        out.push(parsed);
      } catch {
        // Skip malformed NDJSON line
      }
    }
    return out;
  }

  public buildArtifactObjectKey(runId: string, artifactId: string, fileName: string): string {
    const stored = this.cachedStored;
    const safeRun = runId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeArt = artifactId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeFile = fileName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'artifact.bin';
    const prefix = stored.prefix ? `${stored.prefix}/artifacts` : 'artifacts';
    return `${prefix}/${safeRun}/${safeArt}_${safeFile}`;
  }

  public async putArtifactObject(
    runId: string,
    artifactId: string,
    fileName: string,
    body: Buffer,
    contentType = 'application/octet-stream'
  ): Promise<{ objectKey: string; sizeBytes: number }> {
    const objectKey = this.buildArtifactObjectKey(runId, artifactId, fileName);
    await this.putObject(objectKey, body, contentType);
    this.offloadedBytesTotal += body.length;
    return { objectKey, sizeBytes: body.length };
  }

  public async getArtifactObject(objectKey: string): Promise<Buffer> {
    return this.getObject(objectKey);
  }

  public createPresignedArtifactUrl(
    objectKey: string,
    expiresInSeconds = Number(process.env.ARTIFACT_PRESIGN_TTL_SEC || 300),
    downloadFileName?: string
  ): { url: string; expiresAt: string; expiresInSeconds: number } | null {
    if (!this.isReady()) return null;
    const stored = this.cachedStored;
    const secretKey = this.cachedSecretKey;
    if (!stored.accessKeyId || !secretKey) return null;
    return signAwsV4PresignedGetUrl({
      endpoint: stored.endpoint,
      bucket: stored.bucket,
      objectKey,
      region: stored.region,
      accessKeyId: stored.accessKeyId,
      secretAccessKey: secretKey,
      forcePathStyle: stored.forcePathStyle,
      expiresInSeconds,
      downloadFileName,
    });
  }

  public async testConnection(): Promise<GarageStorageTestResult> {
    const { stored } = await this.loadStored();
    const started = Date.now();
    const probeKey = `${stored.prefix ? `${stored.prefix}/` : ''}_probe_${crypto.randomBytes(4).toString('hex')}.txt`;
    const probeBody = Buffer.from(`cronforge-garage-probe:${new Date().toISOString()}`, 'utf8');

    try {
      await assertSafeGarageEndpointAsync(stored.endpoint);
      await this.putObject(probeKey, probeBody, 'text/plain');
      const roundtrip = await this.getObject(probeKey);
      if (roundtrip.toString('utf8') !== probeBody.toString('utf8')) {
        throw new Error('Garage S3 round-trip payload mismatch');
      }
      await this.deleteObject(probeKey).catch((err) => {
        logger.debug({ err, probeKey }, 'Failed to clean up Garage S3 probe object');
      });
      return {
        ok: true,
        endpoint: stored.endpoint,
        bucket: stored.bucket,
        region: stored.region,
        latencyMs: Math.max(1, Date.now() - started),
        objectKey: probeKey,
        message: `Garage S3 round-trip (PUT/GET/DELETE) verified on bucket "${stored.bucket}" (region=${stored.region}, pathStyle=${stored.forcePathStyle})`,
      };
    } catch (err) {
      return {
        ok: false,
        endpoint: stored.endpoint,
        bucket: stored.bucket,
        region: stored.region,
        latencyMs: Math.max(1, Date.now() - started),
        objectKey: null,
        message: err instanceof Error ? err.message : 'Garage S3 connection failed',
      };
    }
  }
}
