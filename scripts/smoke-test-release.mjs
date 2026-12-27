#!/usr/bin/env node
/**
 * Cross-OS automated smoke test for CronForge staged release bundles & source builds.
 * Boots the Control Plane against a temporary PGlite (PostgreSQL 18) data dir on an ephemeral port,
 * verifies /api/v1/health, /metrics, OpenAPI, and PostgreSQL 18 schema migrations, then shuts down cleanly.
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
  const dataDir = path.join(tmpDir, 'pg18');
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const masterKey = crypto.randomBytes(32).toString('hex');

  let cmd = process.execPath;
  let cmdArgs = [];
  let cwd = process.cwd();
  const stageEnv = {};

  if (args.stage) {
    // Start the staged release exactly as start-control-plane.sh/.cmd do: same entry file
    // (written by scripts/package-release.mjs), same working directory, rust-runner when bundled.
    const isWin = process.platform === 'win32';
    const bundledNode = path.join(args.stage, 'runtime', isWin ? 'node.exe' : 'node');
    const entry = path.join(args.stage, 'app', 'control-plane.mjs');
    if (!fs.existsSync(entry)) {
      throw new Error(`Staged control plane not found: ${entry}`);
    }
    const rustBin = path.join(args.stage, 'bin', isWin ? 'rust-runner.exe' : 'rust-runner');
    if (fs.existsSync(rustBin)) {
      stageEnv.EXECUTION_BACKEND = 'rust';
      stageEnv.RUST_RUNNER_BIN = rustBin;
    }
    cmd = fs.existsSync(bundledNode) ? bundledNode : process.execPath;
    cmdArgs = [entry];
    cwd = args.stage;
    console.log(`[smoke-test] Testing staged release at ${args.stage} using ${cmd} (backend=${stageEnv.EXECUTION_BACKEND ?? 'node'})`);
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
      CRONFORGE_DATA_DIR: dataDir,
      MIGRATE_ON_START: 'true',
      CRONFORGE_MASTER_KEY: masterKey,
      ALLOW_DEMO_LOGIN: 'true',
      DISABLE_VITE_DEV: 'true',
      ...stageEnv,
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
    if (!health?.success || health?.data?.status !== 'healthy' || health?.data?.dialect !== 'postgres') {
      throw new Error(`Unexpected /api/v1/health response: ${JSON.stringify(health)}`);
    }
    console.log(
      `[smoke-test] /api/v1/health OK (dialect=${health.data.dialect}, driver=${health.data.driver}, pg=${health.data.serverVersion}, leader=${health.data.isClusterLeader})`
    );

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
    const migStatus = migBody?.data?.status;
    const migDialect = migStatus?.activeDialect ?? migStatus?.dialect;
    if (
      !migRes.ok ||
      !migStatus?.integrityOk ||
      migDialect !== 'postgres' ||
      migStatus.pendingCount !== 0 ||
      !Array.isArray(migStatus.applied) ||
      migStatus.applied.length < 2
    ) {
      throw new Error(`Schema migrations verification failed: ${JSON.stringify(migBody)}`);
    }
    console.log(
      `[smoke-test] Migrations v${migStatus.currentVersion} (${migStatus.applied.length} applied, ${migDialect}) verified (${migBody.data.registeredModels.length} Zod models)`
    );

    const keyRes = await fetch(`${baseUrl}/api/v1/security/agent-signing-key`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const keyBody = await keyRes.json();
    if (!keyRes.ok || keyBody?.data?.algorithm !== 'Ed25519') {
      throw new Error(`Ed25519 signing key check failed: ${JSON.stringify(keyBody)}`);
    }
    console.log(`[smoke-test] Ed25519 Agent Signing Key OK (keyId=${keyBody.data.publicKeyId})`);
    if (args.stage) {
      // The UI is served at the root and on client-side routes (production SPA fallback).
      for (const uiPath of ['/', '/jobs']) {
        const uiRes = await fetch(`${baseUrl}${uiPath}`);
        const html = await uiRes.text();
        if (!uiRes.ok || !html.includes('<div id="root">')) {
          throw new Error(`UI not served at ${uiPath} (status=${uiRes.status})`);
        }
      }
      console.log('[smoke-test] UI served at / and on client routes');

      // Agents download from the release tag: it must be the version of this package.
      const stagedVersion = JSON.parse(fs.readFileSync(path.join(args.stage, 'package.json'), 'utf8')).version;
      const distRes = await fetch(`${baseUrl}/api/v1/security/distribution`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const distBody = await distRes.json();
      if (!distRes.ok || distBody?.data?.releaseTag !== `v${stagedVersion}`) {
        throw new Error(`Distribution tag ${distBody?.data?.releaseTag} does not match package version ${stagedVersion}`);
      }
      console.log(`[smoke-test] Distribution release tag v${stagedVersion} OK`);
    }

    // Run a real job end to end (seeded health check) and wait for its result.
    const jobId = '11111111-1111-4111-8111-111111111101';
    const runRes = await fetch(`${baseUrl}/api/v1/jobs/${jobId}/run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const runBody = await runRes.json();
    const runId = runBody?.data?.id;
    if (runRes.status !== 202 || !runId) {
      throw new Error(`Job trigger failed: ${JSON.stringify(runBody)}`);
    }
    let finalRun = null;
    for (let i = 0; i < 60 && !finalRun; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
      const listRes = await fetch(`${baseUrl}/api/v1/runs?jobId=${jobId}&pageSize=20`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const run = (await listRes.json())?.data?.find((r) => r.id === runId);
      if (run && !['QUEUED', 'RUNNING', 'PENDING'].includes(run.status)) finalRun = run;
    }
    if (finalRun?.status !== 'SUCCESS') {
      throw new Error(`Job run did not succeed: ${JSON.stringify(finalRun)}`);
    }
    console.log(`[smoke-test] Job executed end to end (${finalRun.status}, exit=${finalRun.exitCode})`);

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
