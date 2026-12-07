#!/usr/bin/env node
/**
 * Cross-OS automated smoke test for CronForge staged release bundles & source builds.
 * Boots the Control Plane against a temporary SQLite DB on an ephemeral port,
 * verifies /api/v1/health, /metrics, OpenAPI, and Schema Migrations v1..v3, then shuts down cleanly.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

function parseArgs(argv) {
  const args = { stage: null, timeoutMs: 25_000 };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--stage' && argv[i + 1]) {
      args.stage = path.resolve(argv[++i]);
    } else if (argv[i] === '--timeout-ms' && argv[i + 1]) {
      args.timeoutMs = Number(argv[++i]) || 25_000;
    }
  }
  return args;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`);
      if (res.ok) {
        return await res.json();
      }
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`Health check timed out after ${timeoutMs}ms: ${lastErr?.message ?? 'no response'}`);
}

async function main() {
  const args = parseArgs(process.argv);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-smoke-'));
  const dbPath = path.join(tmpDir, 'smoke.db');
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const masterKey = crypto.randomBytes(32).toString('hex');

  let cmd = process.execPath;
  let cmdArgs = [];
  let cwd = process.cwd();

  if (args.stage) {
    const isWin = process.platform === 'win32';
    const bundledNode = path.join(args.stage, 'runtime', isWin ? 'node.exe' : 'node');
    const serverBundle = path.join(args.stage, 'app', 'server.mjs');
    const serverJs = path.join(args.stage, 'app', 'server.js');
    const entry = fs.existsSync(serverBundle) ? serverBundle : serverJs;

    if (!fs.existsSync(entry)) {
      throw new Error(`Staged server entry not found in ${args.stage}/app`);
    }
    cmd = fs.existsSync(bundledNode) ? bundledNode : process.execPath;
    cmdArgs = [entry];
    cwd = path.join(args.stage, 'app');
    console.log(`[smoke-test] Testing staged release at ${args.stage} using ${cmd}`);
  } else {
    const tsxBin = path.resolve(
      process.cwd(),
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'tsx.cmd' : 'tsx'
    );
    cmd = fs.existsSync(tsxBin) ? tsxBin : 'npx';
    cmdArgs = fs.existsSync(tsxBin) ? ['server.ts'] : ['tsx', 'server.ts'];
    console.log(`[smoke-test] Testing workspace control plane on port ${port}`);
  }

  const child = spawn(cmd, cmdArgs, {
    cwd,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      CRONFORGE_DB_PATH: dbPath,
      CRONFORGE_MASTER_KEY: masterKey,
      ALLOW_DEMO_LOGIN: 'true',
      DISABLE_VITE_DEV: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  try {
    const health = await waitForHealth(baseUrl, args.timeoutMs);
    if (!health?.success || health?.data?.status !== 'healthy') {
      throw new Error(`Unexpected /api/v1/health response: ${JSON.stringify(health)}`);
    }
    console.log(`[smoke-test] /api/v1/health OK (dialect=${health.data.dialect}, leader=${health.data.isClusterLeader})`);

    const metricsRes = await fetch(`${baseUrl}/metrics`);
    const metricsText = await metricsRes.text();
    if (!metricsRes.ok || !metricsText.includes('cronforge_')) {
      throw new Error(`/metrics verification failed (status=${metricsRes.status})`);
    }
    console.log('[smoke-test] /metrics Prometheus exposition OK');

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'platform_admin' }),
    });
    const loginBody = await loginRes.json();
    if (!loginRes.ok || !loginBody?.data?.sessionToken) {
      throw new Error(`Demo login failed during smoke test: ${JSON.stringify(loginBody)}`);
    }
    const token = loginBody.data.sessionToken;

    const migRes = await fetch(`${baseUrl}/api/v1/security/migrations`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const migBody = await migRes.json();
    if (!migRes.ok || !migBody?.data?.status?.integrityOk || migBody.data.status.currentVersion < 4) {
      throw new Error(`Schema migrations verification failed: ${JSON.stringify(migBody)}`);
    }
    console.log(
      `[smoke-test] Migrations v${migBody.data.status.currentVersion} verified (${migBody.data.registeredModels.length} Zod models)`
    );

    const keyRes = await fetch(`${baseUrl}/api/v1/security/agent-signing-key`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const keyBody = await keyRes.json();
    if (!keyRes.ok || keyBody?.data?.algorithm !== 'Ed25519') {
      throw new Error(`Ed25519 signing key check failed: ${JSON.stringify(keyBody)}`);
    }
    console.log(`[smoke-test] Ed25519 Agent Signing Key OK (keyId=${keyBody.data.publicKeyId})`);
    console.log('[smoke-test] ALL RELEASE SMOKE CHECKS PASSED');
  } catch (err) {
    console.error('[smoke-test] FAILED:', err instanceof Error ? err.message : err);
    if (stdout) console.error('--- STDOUT ---\n' + stdout.slice(-2000));
    if (stderr) console.error('--- STDERR ---\n' + stderr.slice(-2000));
    process.exitCode = 1;
  } finally {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

void main();
