import crypto from 'node:crypto';
import { redactSecrets } from './crypto.js';
import type { ControlPlaneDb } from './db.js';
import type { WorkflowXcomRecord, XcomValueType } from './types.js';
import { validateWithZod, xcomEntrySchema } from './validation.js';

const MAX_XCOM_PAYLOAD_BYTES = 32_768;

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

export class XcomService {
  constructor(private readonly store: ControlPlaneDb) {}

  public async recordOutput(params: {
    workflowRunId: string;
    runId: string;
    jobId: string;
    key: string;
    value: unknown;
    redactValues?: string[];
  }): Promise<WorkflowXcomRecord | null> {
    const validated = validateWithZod(xcomEntrySchema, { key: params.key, value: params.value });
    if (!validated.ok) return null;

    const { value: safeValue, redacted } = redactUnknownDeep(validated.data.value, params.redactValues ?? []);
    const payloadJson = JSON.stringify(safeValue);
    if (Buffer.byteLength(payloadJson, 'utf8') > MAX_XCOM_PAYLOAD_BYTES) {
      return null;
    }

    const id = `xcom_${crypto.randomBytes(6).toString('hex')}`;
    const valueType = inferValueType(safeValue);
    const now = new Date();

    await this.store.repos.dagXcom.upsertXcom({
      id,
      workflowRunId: params.workflowRunId,
      runId: params.runId,
      jobId: params.jobId,
      key: validated.data.key,
      valueType,
      payloadJson,
      redacted: redacted ? 1 : 0,
      createdAt: now,
    });

    return {
      id,
      workflowRunId: params.workflowRunId,
      runId: params.runId,
      jobId: params.jobId,
      key: validated.data.key,
      valueType,
      value: safeValue,
      redacted,
      createdAt: now.toISOString(),
    };
  }

  public async captureFromLogLine(params: {
    workflowRunId?: string | null;
    runId: string;
    jobId: string;
    line: string;
    redactValues?: string[];
  }): Promise<WorkflowXcomRecord | null> {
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

  public async listByWorkflow(workflowRunId: string): Promise<WorkflowXcomRecord[]> {
    const rows = await this.store.repos.dagXcom.listXcomByWorkflow(workflowRunId);
    return rows.map(mapXcomRepoRow);
  }

  public async listByRun(runId: string): Promise<WorkflowXcomRecord[]> {
    const rows = await this.store.repos.dagXcom.listXcomByRun(runId);
    return rows.map(mapXcomRepoRow);
  }

  public async buildDownstreamEnv(workflowRunId: string): Promise<Record<string, string>> {
    const items = await this.listByWorkflow(workflowRunId);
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

function mapXcomRepoRow(row: {
  id: string;
  workflowRunId: string;
  runId: string;
  jobId: string;
  jobName: string | null;
  jobSlug: string | null;
  key: string;
  valueType: string;
  payloadJson: string;
  redacted: number;
  createdAt: string;
}): WorkflowXcomRecord {
  let value: unknown = null;
  try {
    value = JSON.parse(row.payloadJson);
  } catch {
    value = row.payloadJson;
  }
  const valueType: XcomValueType =
    row.valueType === 'number' || row.valueType === 'boolean' || row.valueType === 'json'
      ? row.valueType
      : 'string';
  return {
    id: row.id,
    workflowRunId: row.workflowRunId,
    runId: row.runId,
    jobId: row.jobId,
    jobName: row.jobName ?? undefined,
    jobSlug: row.jobSlug ?? undefined,
    key: row.key,
    valueType,
    value,
    redacted: Boolean(row.redacted),
    createdAt: row.createdAt,
  };
}
