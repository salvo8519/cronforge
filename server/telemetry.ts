import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { ControlPlaneDb } from './db.js';
import { logger } from './logger.js';
import { assertSafeOutboundUrl } from './security.js';
import type { TelemetryConfig, TraceSpanRecord } from './types.js';

export interface W3CTraceContext {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  sampled: boolean;
  traceparent: string;
}

export const DEFAULT_TELEMETRY_CONFIG: TelemetryConfig = {
  enabled: false,
  serviceName: 'cronforge-control-plane',
  otlpEndpoint: '',
  sampleRate: 1.0,
  propagateTraceContext: true,
  headers: {},
};

const MAX_RECENT_SPANS = 80;

export function generateTraceId(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function generateSpanId(): string {
  return crypto.randomBytes(8).toString('hex');
}

export function formatTraceparent(traceId: string, spanId: string, sampled = true): string {
  return `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`;
}

export function parseTraceparent(
  header?: string | null
): { traceId: string; parentSpanId: string; sampled: boolean } | null {
  if (!header) return null;
  const trimmed = header.trim().toLowerCase();
  const match = trimmed.match(/^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/);
  if (!match) return null;
  const [, version, traceId, parentSpanId, flags] = match;
  if (version === 'ff') return null;
  if (/^0+$/.test(traceId) || /^0+$/.test(parentSpanId)) return null;
  const sampled = (Number.parseInt(flags, 16) & 0x01) === 1;
  return { traceId, parentSpanId, sampled };
}

function normalizeConfig(raw: Partial<TelemetryConfig>): TelemetryConfig {
  return {
    enabled: Boolean(raw.enabled),
    serviceName: raw.serviceName?.trim() || DEFAULT_TELEMETRY_CONFIG.serviceName,
    otlpEndpoint: raw.otlpEndpoint?.trim() || '',
    sampleRate:
      typeof raw.sampleRate === 'number' && Number.isFinite(raw.sampleRate)
        ? Math.max(0, Math.min(1, raw.sampleRate))
        : 1.0,
    propagateTraceContext: raw.propagateTraceContext !== false,
    headers: raw.headers && typeof raw.headers === 'object' ? { ...raw.headers } : {},
  };
}

/**
 * Lightweight OpenTelemetry & W3C Trace Context manager.
 * Propagates `traceparent` across API -> Job Runs -> Native Connectors -> Remote Agents,
 * maintains an in-memory ring buffer for UI inspection, and exports standard OTLP/HTTP JSON spans.
 * Caches telemetry configuration in memory after init()/updateConfig() so HTTP hot-path middleware
 * stays synchronous with zero per-request DB overhead.
 */
export class TelemetryService {
  private recentSpans: TraceSpanRecord[] = [];
  private exportedCount = 0;
  private lastExportError: string | null = null;
  private cachedConfig: TelemetryConfig = { ...DEFAULT_TELEMETRY_CONFIG, headers: {} };

  constructor(private readonly store: ControlPlaneDb) {}

  public async init(): Promise<TelemetryConfig> {
    const raw = await this.store.getSetting<Partial<TelemetryConfig>>('telemetry_config', DEFAULT_TELEMETRY_CONFIG);
    this.cachedConfig = normalizeConfig(raw);
    return this.getConfig();
  }

  public getConfig(): TelemetryConfig {
    return {
      ...this.cachedConfig,
      headers: { ...this.cachedConfig.headers },
    };
  }

  public async refreshConfig(): Promise<TelemetryConfig> {
    return this.init();
  }

  public async updateConfig(next: Partial<TelemetryConfig>): Promise<TelemetryConfig> {
    const current = await this.init();
    const merged: TelemetryConfig = {
      enabled: next.enabled !== undefined ? Boolean(next.enabled) : current.enabled,
      serviceName: next.serviceName?.trim() || current.serviceName,
      otlpEndpoint: next.otlpEndpoint !== undefined ? next.otlpEndpoint.trim() : current.otlpEndpoint,
      sampleRate:
        next.sampleRate !== undefined ? Math.max(0, Math.min(1, Number(next.sampleRate))) : current.sampleRate,
      propagateTraceContext:
        next.propagateTraceContext !== undefined ? Boolean(next.propagateTraceContext) : current.propagateTraceContext,
      headers: next.headers !== undefined ? { ...next.headers } : { ...current.headers },
    };
    await this.store.setSetting('telemetry_config', merged);
    this.cachedConfig = merged;
    return this.getConfig();
  }

  public getStatus(): {
    config: TelemetryConfig;
    bufferedSpans: number;
    exportedCount: number;
    lastExportError: string | null;
  } {
    return {
      config: this.getConfig(),
      bufferedSpans: this.recentSpans.length,
      exportedCount: this.exportedCount,
      lastExportError: this.lastExportError,
    };
  }

  public getRecentSpans(limit = 30): TraceSpanRecord[] {
    return this.recentSpans.slice(0, Math.max(1, Math.min(MAX_RECENT_SPANS, limit)));
  }

  public createChildContext(parentTraceId?: string | null, parentSpanId?: string | null): W3CTraceContext {
    const cfg = this.cachedConfig;
    const traceId =
      parentTraceId && /^[0-9a-f]{32}$/i.test(parentTraceId) ? parentTraceId.toLowerCase() : generateTraceId();
    const spanId = generateSpanId();
    const sampled = cfg.sampleRate >= 1 || Math.random() < cfg.sampleRate;
    return {
      traceId,
      spanId,
      parentSpanId: parentSpanId && /^[0-9a-f]{16}$/i.test(parentSpanId) ? parentSpanId.toLowerCase() : null,
      sampled,
      traceparent: formatTraceparent(traceId, spanId, sampled),
    };
  }

  public middleware() {
    return (req: Request, res: Response, next: NextFunction): void => {
      const incomingHeader = typeof req.headers.traceparent === 'string' ? req.headers.traceparent : undefined;
      const parsed = parseTraceparent(incomingHeader);
      const cfg = this.cachedConfig;
      const traceId = parsed?.traceId ?? generateTraceId();
      const spanId = generateSpanId();
      const parentSpanId = parsed?.parentSpanId ?? null;
      const sampled = parsed ? parsed.sampled : cfg.sampleRate >= 1 || Math.random() < cfg.sampleRate;
      const traceparent = formatTraceparent(traceId, spanId, sampled);

      const ctx: W3CTraceContext = { traceId, spanId, parentSpanId, sampled, traceparent };
      (req as Request & { traceContext?: W3CTraceContext }).traceContext = ctx;
      res.setHeader('traceparent', traceparent);
      res.setHeader('X-Trace-Id', traceId);

      const startedMs = Date.now();
      const startedAt = new Date(startedMs).toISOString();
      res.on('finish', () => {
        if (!req.path.startsWith('/api/')) return;
        const durationMs = Math.max(1, Date.now() - startedMs);
        this.recordSpan({
          traceId,
          spanId,
          parentSpanId,
          name: `${req.method} ${req.path}`,
          kind: 'SERVER',
          status: res.statusCode >= 500 ? 'ERROR' : 'OK',
          startedAt,
          durationMs,
          attributes: {
            'http.method': req.method,
            'http.target': req.path,
            'http.status_code': res.statusCode,
            'cronforge.request_id': req.requestId ?? '',
          },
        });
      });

      next();
    };
  }

  public recordSpan(span: TraceSpanRecord): void {
    this.recentSpans.unshift(span);
    if (this.recentSpans.length > MAX_RECENT_SPANS) {
      this.recentSpans.length = MAX_RECENT_SPANS;
    }

    const cfg = this.cachedConfig;
    if (cfg.enabled && cfg.otlpEndpoint) {
      void this.exportSpansOtlp([span], cfg).catch((err) => {
        logger.debug({ err }, 'Async OTLP span export failed');
      });
    }
  }

  public async sendTestSpan(): Promise<{
    ok: boolean;
    traceId: string;
    spanId: string;
    exported: boolean;
    message: string;
  }> {
    const cfg = await this.init();
    const ctx = this.createChildContext();
    const span: TraceSpanRecord = {
      traceId: ctx.traceId,
      spanId: ctx.spanId,
      parentSpanId: null,
      name: 'cronforge.telemetry.selftest',
      kind: 'INTERNAL',
      status: 'OK',
      startedAt: new Date().toISOString(),
      durationMs: 2,
      attributes: {
        'service.name': cfg.serviceName,
        'cronforge.selftest': true,
      },
    };
    this.recentSpans.unshift(span);
    if (this.recentSpans.length > MAX_RECENT_SPANS) {
      this.recentSpans.length = MAX_RECENT_SPANS;
    }

    if (!cfg.otlpEndpoint) {
      return {
        ok: true,
        traceId: span.traceId,
        spanId: span.spanId,
        exported: false,
        message: 'Local W3C span recorded cleanly (configure an OTLP/HTTP endpoint to export externally).',
      };
    }

    const exportRes = await this.exportSpansOtlp([span], cfg);
    return {
      ok: exportRes.ok,
      traceId: span.traceId,
      spanId: span.spanId,
      exported: exportRes.ok,
      message: exportRes.ok
        ? `Test span exported cleanly to ${cfg.otlpEndpoint}`
        : `OTLP export failed: ${exportRes.error ?? 'Unknown error'}`,
    };
  }

  private async exportSpansOtlp(
    spans: TraceSpanRecord[],
    cfg: TelemetryConfig
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const safeUrl = await assertSafeOutboundUrl(cfg.otlpEndpoint);
      const startUnixNano = (iso: string) => `${BigInt(new Date(iso).getTime()) * 1_000_000n}`;
      const endUnixNano = (iso: string, durMs: number) =>
        `${BigInt(new Date(iso).getTime() + Math.max(1, durMs)) * 1_000_000n}`;

      const body = {
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: 'service.name', value: { stringValue: cfg.serviceName } },
                { key: 'telemetry.sdk.name', value: { stringValue: 'cronforge-otel-lite' } },
              ],
            },
            scopeSpans: [
              {
                scope: { name: 'cronforge.control_plane', version: '2.0.0' },
                spans: spans.map((s) => ({
                  traceId: s.traceId,
                  spanId: s.spanId,
                  ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
                  name: s.name,
                  kind: s.kind === 'SERVER' ? 2 : s.kind === 'CLIENT' ? 3 : 1,
                  startTimeUnixNano: startUnixNano(s.startedAt),
                  endTimeUnixNano: endUnixNano(s.startedAt, s.durationMs),
                  attributes: Object.entries(s.attributes).map(([key, val]) => ({
                    key,
                    value:
                      typeof val === 'number'
                        ? { doubleValue: val }
                        : typeof val === 'boolean'
                          ? { boolValue: val }
                          : { stringValue: String(val) },
                  })),
                  status: { code: s.status === 'ERROR' ? 2 : 1 },
                })),
              },
            ],
          },
        ],
      };

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      try {
        const resp = await fetch(safeUrl.toString(), {
          method: 'POST',
          redirect: 'manual',
          headers: {
            'Content-Type': 'application/json',
            ...cfg.headers,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!resp.ok) {
          this.lastExportError = `HTTP ${resp.status}`;
          return { ok: false, error: this.lastExportError };
        }
        this.exportedCount += spans.length;
        this.lastExportError = null;
        return { ok: true };
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      this.lastExportError = err instanceof Error ? err.message : 'OTLP export error';
      return { ok: false, error: this.lastExportError };
    }
  }
}
