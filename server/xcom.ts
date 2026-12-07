import crypto from 'node:crypto';
import { redactSecrets } from './crypto.js';
import type { ControlPlaneDb } from './db.js';
import type { WorkflowXcomRecord, XcomValueType } from './types.js';
import { validateWithZod, xcomEntrySchema } from './validation.js';

const MAX_XCOM_PAYLOAD_BYTES = 32_768; // 32 KiB per key

export interface ParsedXcomLine {
  key: string;
  value: unknown;
}

function inferValueType(val: unknown): XcomValueType {
  if (typeof val === 'number') return 'number';
  if (typeof val === 'boolean') return 'boolean';
  if (typeof val === 'string') return 'string';
  return 'json';
}

function parseScalarOrJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

/**
 * Parses structured XCom lines emitted on stdout by scripts or remote agents:
 *   1. `::cf-output key=archive_path value=/mnt/exports/out.zip`
 *   2. `::cf-xcom {"key":"rows_processed","value":420}`
 */
export function parseXcomFromLine(rawLine: string): ParsedXcomLine | null {
  const trimmed = rawLine.trim();
  if (trimmed.startsWith('::cf-xcom ')) {
    const jsonPart = trimmed.slice('::cf-xcom '.length).trim();
    try {
      const parsed = JSON.parse(jsonPart) as { key?: unknown; value?: unknown };
      if (typeof parsed.key === 'string' && parsed.value !== undefined) {
        return { key: parsed.key.trim(), value: parsed.value };
      }
    } catch {
      return null;
    }
    return null;
  }

  if (trimmed.startsWith('::cf-output ')) {
    const rest = trimmed.slice('::cf-output '.length).trim();
    const match = rest.match(/^key=([A-Za-z_][A-Za-z0-9_.-]{0,63})\s+value=(.*)$/);
    if (match) {
      return {
        key: match[1],
        value: parseScalarOrJson(match[2]),
      };
    }
    // Also support shorthand `::cf-output my_key=my_value`
    const shortMatch = rest.match(/^([A-Za-z_][A-Za-z0-9_.-]{0,63})=(.*)$/);
    if (shortMatch) {
      return {
        key: shortMatch[1],
        value: parseScalarOrJson(shortMatch[2]),
      };
    }
  }

  return null;
}

function redactUnknownDeep(value: unknown, secrets: string[]): { value: unknown; redacted: boolean } {
  if (!secrets.length) return { value, redacted: false };
  let redacted = false;
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      const cleaned = redactSecrets(node, secrets);
      if (cleaned !== node) redacted = true;
      return cleaned;
    }
    if (Array.isArray(node)) {
      return node.map(walk);
    }
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = walk(v);
      }
      return out;
    }
    return node;
  };
  return { value: walk(value), redacted };
}

function toEnvSegment(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

/**
 * Typed Workflow XCom (Cross-Communication) Bus for DAG jobs.
 * Persists validated, secret-redacted typed outputs from upstream nodes and
 * automatically injects them into downstream DAG child job environments.
 */
export class XcomService {
  constructor(private readonly store: ControlPlaneDb) {}

  public recordOutput(params: {
    workflowRunId: string;
    runId: string;
    jobId: string;
    key: string;
    value: unknown;
    redactValues?: string[];
  }): WorkflowXcomRecord | null {
    const validated = validateWithZod(xcomEntrySchema, { key: params.key, value: params.value });
    if (!validated.ok) return null;

    const { value: safeValue, redacted } = redactUnknownDeep(validated.data.value, params.redactValues ?? []);
    const payloadJson = JSON.stringify(safeValue);
    if (Buffer.byteLength(payloadJson, 'utf8') > MAX_XCOM_PAYLOAD_BYTES) {
      return null;
    }

    const id = `xcom_${crypto.randomBytes(6).toString('hex')}`;
    const valueType = inferValueType(safeValue);
    const now = new Date().toISOString();

    this.store.db
      .prepare(
        `INSERT INTO workflow_xcom (id, workflow_run_id, run_id, job_id, key, value_type, payload_json, redacted, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(workflow_run_id, job_id, key) DO UPDATE SET
           run_id = excluded.run_id,
           value_type = excluded.value_type,
           payload_json = excluded.payload_json,
           redacted = excluded.redacted,
           created_at = excluded.created_at`
      )
      .run(
        id,
        params.workflowRunId,
        params.runId,
        params.jobId,
        validated.data.key,
        valueType,
        payloadJson,
        redacted ? 1 : 0,
        now
      );

    return {
      id,
      workflowRunId: params.workflowRunId,
      runId: params.runId,
      jobId: params.jobId,
      key: validated.data.key,
      valueType,
      value: safeValue,
      redacted,
      createdAt: now,
    };
  }

  public captureFromLogLine(params: {
    workflowRunId?: string | null;
    runId: string;
    jobId: string;
    line: string;
    redactValues?: string[];
  }): WorkflowXcomRecord | null {
    if (!params.workflowRunId) return null;
    const parsed = parseXcomFromLine(params.line);
    if (!parsed) return null;
    return this.recordOutput({
      workflowRunId: params.workflowRunId,
      runId: params.runId,
      jobId: params.jobId,
      key: parsed.key,
      value: parsed.value,
      redactValues: params.redactValues,
    });
  }

  public listByWorkflow(workflowRunId: string): WorkflowXcomRecord[] {
    const rows = this.store.db
      .prepare(
        `SELECT x.*, j.name as job_name, j.slug as job_slug
         FROM workflow_xcom x
         LEFT JOIN jobs j ON j.id = x.job_id
         WHERE x.workflow_run_id = ?
         ORDER BY x.created_at ASC`
      )
      .all(workflowRunId) as Array<Record<string, unknown>>;
    return rows.map(mapXcomRow);
  }

  public listByRun(runId: string): WorkflowXcomRecord[] {
    const rows = this.store.db
      .prepare(
        `SELECT x.*, j.name as job_name, j.slug as job_slug
         FROM workflow_xcom x
         LEFT JOIN jobs j ON j.id = x.job_id
         WHERE x.run_id = ?
         ORDER BY x.created_at ASC`
      )
      .all(runId) as Array<Record<string, unknown>>;
    return rows.map(mapXcomRow);
  }

  /**
   * Builds environment variables containing all upstream XCom outputs for a downstream DAG node.
   * Exposes both:
   *  - `CRONFORGE_XCOM_<PARENT_SLUG>_<KEY>`
   *  - `CRONFORGE_XCOM_<KEY>` (latest upstream key)
   *  - `CRONFORGE_XCOM_JSON` (full typed JSON dictionary grouped by parent job slug)
   */
  public buildDownstreamEnv(workflowRunId: string): Record<string, string> {
    const items = this.listByWorkflow(workflowRunId);
    if (items.length === 0) return {};

    const env: Record<string, string> = {};
    const structured: Record<string, Record<string, unknown>> = {};

    for (const item of items) {
      const parentSlug = item.jobSlug || item.jobId;
      if (!structured[parentSlug]) structured[parentSlug] = {};
      structured[parentSlug][item.key] = item.value;

      const serialized = typeof item.value === 'string' ? item.value : JSON.stringify(item.value);
      const envSlug = toEnvSegment(parentSlug);
      const envKey = toEnvSegment(item.key);
      if (envSlug && envKey) {
        env[`CRONFORGE_XCOM_${envSlug}_${envKey}`] = serialized;
      }
      if (envKey) {
        env[`CRONFORGE_XCOM_${envKey}`] = serialized;
      }
    }

    env.CRONFORGE_XCOM_JSON = JSON.stringify(structured);
    return env;
  }
}

function mapXcomRow(row: Record<string, unknown>): WorkflowXcomRecord {
  let value: unknown = null;
  try {
    value = JSON.parse(String(row.payload_json ?? 'null'));
  } catch {
    value = String(row.payload_json ?? '');
  }
  const vt = String(row.value_type ?? 'string');
  const valueType: XcomValueType = vt === 'number' || vt === 'boolean' || vt === 'json' ? vt : 'string';
  return {
    id: String(row.id),
    workflowRunId: String(row.workflow_run_id),
    runId: String(row.run_id),
    jobId: String(row.job_id),
    jobName: row.job_name ? String(row.job_name) : undefined,
    jobSlug: row.job_slug ? String(row.job_slug) : undefined,
    key: String(row.key),
    valueType,
    value,
    redacted: Boolean(row.redacted),
    createdAt: String(row.created_at),
  };
}
