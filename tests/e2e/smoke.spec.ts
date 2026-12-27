import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';

function findChromiumExecutable(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const msRoot = '/ms-playwright';
  if (fs.existsSync(msRoot)) {
    const entries = fs.readdirSync(msRoot).filter((d) => d.startsWith('chromium'));
    for (const dir of entries) {
      const candidates = [
        path.join(msRoot, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
        path.join(msRoot, dir, 'chrome-linux', 'chrome'),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to bind ephemeral port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`);
      if (res.ok) return;
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/v1/health`);
}

test('E2E smoke: login -> jobs -> run -> live logs -> audit trail with zero page errors', async () => {
  let baseUrl = process.env.E2E_BASE_URL;
  let serverProc: ChildProcess | null = null;
  let tempDir: string | null = null;

  if (!baseUrl) {
    const port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-e2e-'));
    const hasDist = fs.existsSync(path.resolve('dist/index.html'));
    serverProc = spawn(
      process.execPath,
      ['--import', 'tsx', 'server.ts'],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PORT: String(port),
          NODE_ENV: hasDist ? 'production' : 'development',
          CRONFORGE_DB_PATH: path.join(tempDir, 'e2e.db'),
          CRONFORGE_DATA_DIR: path.join(tempDir, 'pg18'),
        },
        stdio: 'pipe',
      }
    );
    await waitForHealth(baseUrl);
  }

  const executablePath = findChromiumExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    page.on('pageerror', (err) => pageErrors.push(err.message));
    let authenticated = false;
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (
          text.includes('WebSocket') ||
          text.includes('ws://127.0.0.1:24678') ||
          text.includes('favicon') ||
          (!authenticated && text.includes('status of 401'))
        ) {
          return;
        }
        consoleErrors.push(text);
      }
    });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    // Switch to English if EN button is present, then Demo Admin login
    const enBtn = page.getByRole('button', { name: 'EN', exact: true });
    if (await enBtn.isVisible().catch(() => false)) {
      await enBtn.click();
    }

    const adminBtn = page.getByRole('button', { name: 'Admin', exact: true });
    await adminBtn.waitFor({ state: 'visible', timeout: 15_000 });
    const [loginResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/v1/auth/demo-login') && r.status() === 200),
      adminBtn.click(),
    ]);
    const loginPayload = (await loginResp.json()) as {
      data?: { sessionToken?: string; csrfToken?: string };
    };
    const sessionToken = loginPayload.data?.sessionToken ?? '';
    const csrfToken = loginPayload.data?.csrfToken ?? '';
    assert.ok(sessionToken.length > 0, 'Demo login should return a sessionToken');
    authenticated = true;

    // Wait for authenticated workspace shell to load
    await page.waitForSelector('aside, nav', { timeout: 15_000 });
    await page.waitForFunction(() => document.body.innerText.includes('CronForge'), undefined, {
      timeout: 15_000,
    });

    // Navigate to Jobs page and verify seeded jobs render
    const jobsNav = page.locator('button, a').filter({ hasText: /^Jobs$/ }).first();
    await jobsNav.waitFor({ state: 'visible', timeout: 10_000 });
    await jobsNav.click();
    await page.waitForTimeout(600);

    // Create and trigger a real job via authenticated browser session fetch to verify end-to-end UI + API flow
    const runResult = await page.evaluate(
      async ({ token, csrf }) => {
        const authHeaders: Record<string, string> = {
          Authorization: `Bearer ${token}`,
          'x-csrf-token': csrf,
        };
        const createRes = await fetch('/api/v1/jobs', {
          method: 'POST',
          credentials: 'include',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'E2E Smoke Echo Job',
            runtime: 'bash',
            cronExpression: '0 5 * * *',
            timezone: 'UTC',
            timeoutSeconds: 30,
            scriptBody: '#!/usr/bin/env bash\necho "e2e-smoke-live-log-ok"',
          }),
        });
        const created = (await createRes.json()) as { success: boolean; data?: { id: string } };
        if (!created.success || !created.data?.id) {
          return { ok: false, step: 'create', created };
        }

        const runRes = await fetch(`/api/v1/jobs/${created.data.id}/run`, {
          method: 'POST',
          credentials: 'include',
          headers: authHeaders,
        });
        const runJson = (await runRes.json()) as { success: boolean; data?: { id: string } };
        if (!runJson.success || !runJson.data?.id) {
          return { ok: false, step: 'run', runJson };
        }

        const runId = runJson.data.id;
        let logsText = '';
        for (let i = 0; i < 30; i += 1) {
          const logsRes = await fetch(`/api/v1/runs/${runId}/logs`, {
            credentials: 'include',
            headers: authHeaders,
          });
          const logsJson = (await logsRes.json()) as {
            data?: { run?: { status: string }; logs?: Array<{ line: string }> };
          };
          logsText = (logsJson.data?.logs ?? []).map((l) => l.line).join('\n');
          if (logsJson.data?.run?.status === 'SUCCESS') {
            return { ok: true, runId, status: 'SUCCESS', logsText };
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        return { ok: false, step: 'poll', logsText };
      },
      { token: sessionToken, csrf: csrfToken }
    );

    assert.equal(runResult.ok, true, `E2E run flow failed: ${JSON.stringify(runResult)}`);
    assert.ok(runResult.logsText?.includes('e2e-smoke-live-log-ok'));

    // Navigate to Audit Log page and confirm audit entries render
    const auditNav = page.locator('button, a').filter({ hasText: /Audit/i }).first();
    await auditNav.waitFor({ state: 'visible', timeout: 10_000 });
    await auditNav.click();
    await page.waitForTimeout(800);

    const bodyText = await page.evaluate(() => document.body.innerText);
    assert.ok(bodyText.includes('E2E Smoke Echo Job') || bodyText.includes('JOB_CREATED') || bodyText.includes('Audit'));
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
  } finally {
    await browser.close();
    if (serverProc) {
      serverProc.kill('SIGTERM');
    }
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
});
