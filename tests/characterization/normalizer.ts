const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const SHA256_REGEX = /^[0-9a-f]{64}$/i;
const PREFIXED_ID_REGEX = /^(job|run|ver|sec|wh|key|usr|rol|mnt|dep|evt|art|dlq|bkp|agt|tok|rel|cor|wfr)_[a-zA-Z0-9_-]{6,}$/;

const VOLATILE_KEYS = new Set([
  'request_id',
  'requestId',
  'timestamp',
  'createdAt',
  'created_at',
  'updatedAt',
  'updated_at',
  'startedAt',
  'started_at',
  'finishedAt',
  'finished_at',
  'expiresAt',
  'expires_at',
  'nextRunAt',
  'next_run_at',
  'lastRunAt',
  'last_run_at',
  'lastHeartbeatAt',
  'last_heartbeat_at',
  'durationMs',
  'duration_ms',
  'uptimeSec',
  'uptime_sec',
  'uptimeSeconds',
  'sessionToken',
  'csrfToken',
  'token',
  'plainKey',
  'apiKey',
  'signingSecret',
  'prevHash',
  'prev_hash',
  'recordHash',
  'record_hash',
  'merkleRoot',
  'merkle_root',
  'traceId',
  'trace_id',
  'spanId',
  'span_id',
  'pid',
  'hostname',
  'instanceId',
  'instance_id',
  'leaderId',
  'leader_id',
  'leaseExpiresAt',
  'ciphertext',
  'salt',
]);

const ID_KEYS = new Set([
  'id',
  'jobId',
  'job_id',
  'runId',
  'run_id',
  'versionId',
  'secretId',
  'webhookId',
  'keyId',
  'userId',
  'roleId',
  'mountId',
  'dependencyId',
  'correlationId',
  'workflowRunId',
  'ticket',
]);

export interface NormalizeOptions {
  preserveKeys?: Set<string>;
}

/**
 * Produces a deterministic, snapshot-safe representation of an API response payload
 * by normalizing dynamic IDs, timestamps, hashes, tokens, and volatile counters.
 */
export function normalizePayload(value: unknown, options?: NormalizeOptions, keyName?: string): unknown {
  const preserve = options?.preserveKeys;

  if (value === null || value === undefined) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => normalizePayload(item, options));
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const child = (value as Record<string, unknown>)[key];
      if (preserve?.has(key)) {
        out[key] = child;
        continue;
      }
      if (VOLATILE_KEYS.has(key)) {
        if (child === null || child === undefined) {
          out[key] = child;
        } else if (typeof child === 'number') {
          out[key] = '<number>';
        } else {
          out[key] = `<${key}>`;
        }
        continue;
      }
      out[key] = normalizePayload(child, options, key);
    }
    return out;
  }

  if (typeof value === 'string') {
    if (keyName && ID_KEYS.has(keyName) && !preserve?.has(keyName)) {
      if (UUID_REGEX.test(value) || PREFIXED_ID_REGEX.test(value)) {
        return `<id:${keyName}>`;
      }
    }
    if (ISO_DATE_REGEX.test(value)) return '<iso-timestamp>';
    if (UUID_REGEX.test(value)) return '<uuid>';
    if (SHA256_REGEX.test(value)) return '<sha256>';
    if (value.startsWith('cfk_')) return '<api-key-token>';
    if (value.startsWith('v1:') || value.startsWith('v2:')) return '<ciphertext>';
    return value;
  }

  return value;
}

export function extractContractShape(value: unknown): unknown {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) {
    if (value.length === 0) return [];
    return [extractContractShape(value[0])];
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = extractContractShape((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return typeof value;
}
