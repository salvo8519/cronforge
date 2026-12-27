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

function computeNextRetryDate(attemptCount: number): Date {
  const baseMs = 15_000 * Math.pow(2, Math.max(0, attemptCount - 1));
  const jitterMs = Math.floor(Math.random() * baseMs * 0.2);
  return new Date(Date.now() + Math.min(baseMs + jitterMs, 300_000));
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

  public async dispatchEvent(event: WebhookEventType, payload: Record<string, unknown>): Promise<void> {
    const rows = await this.store.repos.operations.listEnabledWebhooks();
    const matching = rows.filter((wh) => {
      try {
        const subscribed = JSON.parse(wh.eventsJson) as string[];
        return subscribed.includes(event);
      } catch {
        return false;
      }
    });

    await runWithConcurrency(matching, MAX_PARALLEL_DELIVERIES, async (wh) => {
      await this.deliverOne(
        { id: wh.id, url: wh.url, secretCiphertext: wh.secretCiphertext },
        event,
        payload,
        { maxAttempts: DEFAULT_MAX_ATTEMPTS }
      );
    });
  }

  public async testWebhook(webhookId: string): Promise<WebhookDeliveryRecord> {
    const wh = await this.store.repos.operations.getWebhookById(webhookId);
    if (!wh) {
      throw new Error('Webhook not found');
    }

    return this.deliverOne(
      { id: wh.id, url: wh.url, secretCiphertext: wh.secretCiphertext },
      'job.succeeded',
      {
        test: true,
        message: 'CronForge signed webhook delivery verification',
        webhookName: wh.name,
      },
      { maxAttempts: 1 }
    );
  }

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

  public async processDueRetries(): Promise<number> {
    if (this.retryInFlight) return 0;
    this.retryInFlight = true;
    try {
      const due = await this.store.repos.operations.listDueWebhookRetries(new Date(), 25);

      let processed = 0;
      await runWithConcurrency(due, MAX_PARALLEL_DELIVERIES, async (row) => {
        processed += 1;
        let parsedPayload: Record<string, unknown> = {};
        try {
          parsedPayload = row.payloadJson ? (JSON.parse(row.payloadJson) as Record<string, unknown>) : {};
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
    wh: { url: string; secretCiphertext: string },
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
      const secret = await this.kms.decrypt(wh.secretCiphertext);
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
    wh: { id: string; url: string; secretCiphertext: string },
    event: string,
    payload: Record<string, unknown>,
    opts: { maxAttempts: number }
  ): Promise<WebhookDeliveryRecord> {
    const now = new Date();
    const deliveryId = `whd_${crypto.randomBytes(8).toString('hex')}`;
    const result = await this.executeHttpAttempt(wh, deliveryId, event, payload);

    const maxAttempts = Math.max(1, opts.maxAttempts);
    const shouldRetry = !result.success && maxAttempts > 1;
    const nextRetryDate = shouldRetry ? computeNextRetryDate(1) : null;
    const payloadJson = shouldRetry ? JSON.stringify(payload) : null;

    await this.store.repos.operations.insertWebhookDelivery({
      id: deliveryId,
      webhookId: wh.id,
      event,
      statusCode: result.statusCode,
      success: result.success ? 1 : 0,
      responsePreview: result.responsePreview,
      signatureHeader: result.signatureHeader,
      durationMs: result.durationMs,
      payloadJson,
      attemptCount: 1,
      maxAttempts,
      nextRetryAt: nextRetryDate,
      createdAt: now,
    });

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
      nextRetryAt: nextRetryDate ? nextRetryDate.toISOString() : null,
      createdAt: now.toISOString(),
    };
  }

  private async retryExistingDelivery(
    row: {
      id: string;
      webhookId: string;
      event: string;
      attemptCount: number;
      maxAttempts: number;
      url: string;
      secretCiphertext: string;
      payloadJson: string | null;
    },
    payload: Record<string, unknown>
  ): Promise<void> {
    const nextAttempt = row.attemptCount + 1;
    const result = await this.executeHttpAttempt(
      { url: row.url, secretCiphertext: row.secretCiphertext },
      row.id,
      row.event,
      payload
    );
    const canRetryAgain = !result.success && nextAttempt < row.maxAttempts;
    const nextRetryDate = canRetryAgain ? computeNextRetryDate(nextAttempt) : null;

    await this.store.repos.operations.updateWebhookDelivery(row.id, {
      statusCode: result.statusCode,
      success: result.success ? 1 : 0,
      responsePreview: result.responsePreview,
      signatureHeader: result.signatureHeader,
      durationMs: result.durationMs,
      attemptCount: nextAttempt,
      nextRetryAt: nextRetryDate,
      payloadJson: result.success || !nextRetryDate ? null : row.payloadJson,
    });
  }
}
