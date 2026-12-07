import crypto from 'node:crypto';
import { hmacSha256Hex } from './crypto.js';
import type { ControlPlaneDb } from './db.js';
import type { KmsService } from './kms.js';
import { assertSafeOutboundUrl } from './security.js';
import type { WebhookDeliveryRecord } from './types.js';

export const WEBHOOK_EVENTS = [
  'job.started',
  'job.succeeded',
  'job.failed',
  'job.timeout',
  'job.sla_missed',
  'job.recovered',
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number];

const MAX_PARALLEL_DELIVERIES = 6;
const DEFAULT_MAX_ATTEMPTS = 4;

export function signWebhookPayload(secret: string, timestamp: string, bodyJson: string): string {
  const mac = hmacSha256Hex(secret, `${timestamp}.${bodyJson}`);
  return `t=${timestamp},v1=${mac}`;
}

export function verifyWebhookSignature(
  secret: string,
  signatureHeader: string,
  bodyJson: string,
  maxAgeSec?: number
): boolean {
  const parts: Record<string, string> = {};
  for (const segment of signatureHeader.split(',')) {
    const idx = segment.indexOf('=');
    if (idx <= 0) continue;
    parts[segment.slice(0, idx).trim()] = segment.slice(idx + 1).trim();
  }
  if (!parts.t || !parts.v1 || !/^\d+$/.test(parts.t)) return false;
  if (typeof maxAgeSec === 'number' && maxAgeSec > 0) {
    const age = Math.abs(Math.floor(Date.now() / 1000) - Number(parts.t));
    if (age > maxAgeSec) return false;
  }
  const expected = hmacSha256Hex(secret, `${parts.t}.${bodyJson}`);
  const a = Buffer.from(parts.v1, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function computeNextRetryIso(attemptCount: number): string {
  // Exponential backoff: 15s, 30s, 60s, 120s + up to 20% jitter
  const baseMs = 15_000 * Math.pow(2, Math.max(0, attemptCount - 1));
  const jitterMs = Math.floor(Math.random() * baseMs * 0.2);
  return new Date(Date.now() + Math.min(baseMs + jitterMs, 300_000)).toISOString();
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await worker(current);
    }
  });
  await Promise.all(runners);
}

export class WebhookService {
  private retryInFlight = false;

  constructor(
    private readonly store: ControlPlaneDb,
    private readonly kms: KmsService
  ) {}

  /**
   * Dispatches an event to all matching enabled webhooks concurrently (bounded parallelism)
   * so one slow subscriber cannot stall other subscribers. Failed deliveries are automatically
   * queued with exponential backoff retry timestamps.
   */
  public async dispatchEvent(event: WebhookEventType, payload: Record<string, unknown>): Promise<void> {
    const rows = this.store.db
      .prepare('SELECT id, name, url, events_json, secret_ciphertext FROM webhooks WHERE enabled = 1')
      .all() as Array<{
      id: string;
      name: string;
      url: string;
      events_json: string;
      secret_ciphertext: string;
    }>;

    const matching = rows.filter((wh) => {
      try {
        const subscribed = JSON.parse(wh.events_json) as string[];
        return subscribed.includes(event);
      } catch {
        return false;
      }
    });

    await runWithConcurrency(matching, MAX_PARALLEL_DELIVERIES, async (wh) => {
      await this.deliverOne(wh, event, payload, { maxAttempts: DEFAULT_MAX_ATTEMPTS });
    });
  }

  public async testWebhook(webhookId: string): Promise<WebhookDeliveryRecord> {
    const wh = this.store.db
      .prepare('SELECT id, name, url, events_json, secret_ciphertext FROM webhooks WHERE id = ?')
      .get(webhookId) as
      | {
          id: string;
          name: string;
          url: string;
          events_json: string;
          secret_ciphertext: string;
        }
      | undefined;

    if (!wh) {
      throw new Error('Webhook not found');
    }

    return this.deliverOne(
      wh,
      'job.succeeded',
      {
        test: true,
        message: 'CronForge signed webhook delivery verification',
        webhookName: wh.name,
      },
      { maxAttempts: 1 }
    );
  }

  /**
   * Sends a one-shot signed completion callback for async API job dispatch (`POST /api/v1/jobs/:id/dispatch`).
   * Enforces the same outbound URL safety and manual redirect blocking as webhooks.
   */
  public async deliverRunCallback(
    callbackUrl: string,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; statusCode: number | null; error?: string }> {
    try {
      const safeUrl = await assertSafeOutboundUrl(callbackUrl);
      const timestamp = String(Math.floor(Date.now() / 1000));
      const bodyJson = JSON.stringify(payload);
      const derivedKey = Buffer.from(
        crypto.hkdfSync(
          'sha256',
          this.store.kmsConfig.masterKey,
          'cronforge-callback-hmac-v1',
          'async-run-callback',
          32
        )
      );
      const signingKey = derivedKey.toString('hex');
      const signature = signWebhookPayload(signingKey, timestamp, bodyJson);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8_000);
      try {
        const resp = await fetch(safeUrl.toString(), {
          method: 'POST',
          redirect: 'manual',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'CronForge-AsyncCallback/1.0',
            'X-CronForge-Event': 'run.completed',
            'X-CronForge-Signature': signature,
          },
          body: bodyJson,
          signal: controller.signal,
        });
        if (resp.status >= 300 && resp.status < 400) {
          return { ok: false, statusCode: resp.status, error: `Blocked HTTP redirect (${resp.status})` };
        }
        return { ok: resp.ok, statusCode: resp.status };
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return { ok: false, statusCode: null, error: err instanceof Error ? err.message : 'Callback error' };
    }
  }

  /**
   * Processes due failed webhook deliveries whose `next_retry_at <= now` concurrently.
   */
  public async processDueRetries(): Promise<number> {
    if (this.retryInFlight) return 0;
    this.retryInFlight = true;
    try {
      const nowIso = new Date().toISOString();
      const due = this.store.db
        .prepare(
          `SELECT d.id, d.webhook_id, d.event, d.payload_json, d.attempt_count, d.max_attempts,
                  w.url, w.secret_ciphertext
           FROM webhook_deliveries d
           JOIN webhooks w ON w.id = d.webhook_id
           WHERE d.success = 0
             AND w.enabled = 1
             AND d.next_retry_at IS NOT NULL
             AND d.next_retry_at <= ?
             AND d.attempt_count < d.max_attempts
           ORDER BY d.next_retry_at ASC
           LIMIT 25`
        )
        .all(nowIso) as Array<{
        id: string;
        webhook_id: string;
        event: string;
        payload_json: string | null;
        attempt_count: number;
        max_attempts: number;
        url: string;
        secret_ciphertext: string;
      }>;

      let processed = 0;
      await runWithConcurrency(due, MAX_PARALLEL_DELIVERIES, async (row) => {
        processed += 1;
        let parsedPayload: Record<string, unknown> = {};
        try {
          parsedPayload = row.payload_json ? (JSON.parse(row.payload_json) as Record<string, unknown>) : {};
        } catch {
          parsedPayload = {};
        }
        await this.retryExistingDelivery(row, parsedPayload);
      });

      return processed;
    } finally {
      this.retryInFlight = false;
    }
  }

  private async executeHttpAttempt(
    wh: { url: string; secret_ciphertext: string },
    deliveryId: string,
    event: string,
    payload: Record<string, unknown>
  ): Promise<{
    statusCode: number | null;
    success: boolean;
    responsePreview: string;
    signatureHeader: string;
    durationMs: number;
  }> {
    const started = Date.now();
    const now = new Date().toISOString();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const bodyJson = JSON.stringify({
      id: deliveryId,
      event,
      timestamp: now,
      data: payload,
    });

    let statusCode: number | null = null;
    let success = false;
    let responsePreview = '';
    let signatureHeader = '';

    try {
      const secret = this.kms.decrypt(wh.secret_ciphertext);
      signatureHeader = signWebhookPayload(secret, timestamp, bodyJson);

      const safeUrl = await assertSafeOutboundUrl(wh.url);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8_000);
      try {
        const resp = await fetch(safeUrl.toString(), {
          method: 'POST',
          redirect: 'manual',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'CronForge-Webhook/1.0',
            'X-CronForge-Event': event,
            'X-CronForge-Delivery': deliveryId,
            'X-CronForge-Signature': signatureHeader,
          },
          body: bodyJson,
          signal: controller.signal,
        });
        statusCode = resp.status;
        if (resp.status >= 300 && resp.status < 400) {
          success = false;
          responsePreview = `Blocked HTTP redirect (${resp.status}) on webhook endpoint`;
        } else {
          success = resp.ok;
          responsePreview = (await resp.text()).slice(0, 280);
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      responsePreview = err instanceof Error ? err.message : 'Delivery error';
    }

    return {
      statusCode,
      success,
      responsePreview,
      signatureHeader,
      durationMs: Math.max(1, Date.now() - started),
    };
  }

  private async deliverOne(
    wh: { id: string; url: string; secret_ciphertext: string },
    event: string,
    payload: Record<string, unknown>,
    opts: { maxAttempts: number }
  ): Promise<WebhookDeliveryRecord> {
    const now = new Date().toISOString();
    const deliveryId = `whd_${crypto.randomBytes(8).toString('hex')}`;
    const result = await this.executeHttpAttempt(wh, deliveryId, event, payload);

    const maxAttempts = Math.max(1, opts.maxAttempts);
    const shouldRetry = !result.success && maxAttempts > 1;
    const nextRetryAt = shouldRetry ? computeNextRetryIso(1) : null;
    const payloadJson = shouldRetry ? JSON.stringify(payload) : null;

    this.store.db
      .prepare(
        `INSERT INTO webhook_deliveries (
           id, webhook_id, event, status_code, success, response_preview, signature_header,
           duration_ms, payload_json, attempt_count, max_attempts, next_retry_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
      )
      .run(
        deliveryId,
        wh.id,
        event,
        result.statusCode,
        result.success ? 1 : 0,
        result.responsePreview,
        result.signatureHeader,
        result.durationMs,
        payloadJson,
        maxAttempts,
        nextRetryAt,
        now
      );

    return {
      id: deliveryId,
      webhookId: wh.id,
      event,
      statusCode: result.statusCode,
      success: result.success,
      responsePreview: result.responsePreview,
      signatureHeader: result.signatureHeader,
      durationMs: result.durationMs,
      attemptCount: 1,
      maxAttempts,
      nextRetryAt,
      createdAt: now,
    };
  }

  private async retryExistingDelivery(
    row: {
      id: string;
      webhook_id: string;
      event: string;
      attempt_count: number;
      max_attempts: number;
      url: string;
      secret_ciphertext: string;
    },
    payload: Record<string, unknown>
  ): Promise<void> {
    const nextAttempt = row.attempt_count + 1;
    const result = await this.executeHttpAttempt(
      { url: row.url, secret_ciphertext: row.secret_ciphertext },
      row.id,
      row.event,
      payload
    );
    const canRetryAgain = !result.success && nextAttempt < row.max_attempts;
    const nextRetryAt = canRetryAgain ? computeNextRetryIso(nextAttempt) : null;

    this.store.db
      .prepare(
        `UPDATE webhook_deliveries
         SET status_code = ?, success = ?, response_preview = ?, signature_header = ?,
             duration_ms = ?, attempt_count = ?, next_retry_at = ?,
             payload_json = CASE WHEN ? = 1 OR ? IS NULL THEN NULL ELSE payload_json END
         WHERE id = ?`
      )
      .run(
        result.statusCode,
        result.success ? 1 : 0,
        result.responsePreview,
        result.signatureHeader,
        result.durationMs,
        nextAttempt,
        nextRetryAt,
        result.success ? 1 : 0,
        nextRetryAt,
        row.id
      );
  }
}
