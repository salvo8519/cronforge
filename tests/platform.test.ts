import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { getNextCronRuns, validateCronExpression } from '../server/cron.js';
import { decryptAes256Gcm, encryptAes256Gcm, redactSecrets } from '../server/crypto.js';
import { SEED_JOB_IDS } from '../server/db.js';
import { createPlatform } from '../server/platform.js';
import { assertSafeOutboundUrl } from '../server/security.js';
import { signWebhookPayload, verifyWebhookSignature } from '../server/webhooks.js';

function createTestPlatform() {
  const masterKey = crypto.randomBytes(32).toString('hex');
  return createPlatform({
    dbPath: ':memory:',
    masterKey,
    startScheduler: false,
  });
}

test('AES-256-GCM encryption & atomic KMS zero-downtime rotation', () => {
  const key = crypto.randomBytes(32);
  const cipher = encryptAes256Gcm('top-secret-db-pass', key, 1);
  assert.ok(cipher.startsWith('v1:'));
  assert.equal(decryptAes256Gcm(cipher, () => key), 'top-secret-db-pass');

  const platform = createTestPlatform();
  try {
    const before = platform.store.db
      .prepare('SELECT id, ciphertext, kms_key_version FROM secrets_vault WHERE key_name = ?')
      .get('MONITOR_API_SECRET') as { id: string; ciphertext: string; kms_key_version: number };
    assert.equal(before.kms_key_version, 1);
    const plainBefore = platform.kms.decrypt(before.ciphertext);

    const rotated = platform.kms.rotateKeys({ id: 'usr_admin', email: 'admin@cronforge.io' });
    assert.equal(rotated.newVersion, 2);
    assert.ok(rotated.reencryptedSecrets >= 3);

    const after = platform.store.db
      .prepare('SELECT ciphertext, kms_key_version FROM secrets_vault WHERE id = ?')
      .get(before.id) as { ciphertext: string; kms_key_version: number };
    assert.equal(after.kms_key_version, 2);
    assert.notEqual(after.ciphertext, before.ciphertext);
    assert.equal(platform.kms.decrypt(after.ciphertext), plainBefore);
  } finally {
    platform.close();
  }
});

test('5-field Cron parser validates syntax and computes deterministic next runs', () => {
  assert.equal(validateCronExpression('*/15 * * * *').valid, true);
  assert.equal(validateCronExpression('0 9 * * 1-5').valid, true);
  assert.equal(validateCronExpression('invalid cron').valid, false);
  assert.equal(validateCronExpression('75 * * * *').valid, false);

  const base = new Date('2026-06-01T10:03:00.000Z');
  const runs = getNextCronRuns('*/15 * * * *', 5, 'UTC', base);
  assert.equal(runs.length, 5);
  assert.equal(runs[0], '2026-06-01T10:15:00.000Z');
  assert.equal(runs[1], '2026-06-01T10:30:00.000Z');
  assert.equal(runs[2], '2026-06-01T10:45:00.000Z');
  assert.equal(runs[3], '2026-06-01T11:00:00.000Z');
  assert.equal(runs[4], '2026-06-01T11:15:00.000Z');
});

test('Real Bash script execution, secret redaction, timeout kill, and FORBID_OVERLAP lock', async () => {
  const platform = createTestPlatform();
  try {
    // 1. Secret redaction helper
    assert.equal(
      redactSecrets('Authorization: Bearer super_secret_9911', ['super_secret_9911']),
      'Authorization: Bearer ***REDACTED***'
    );

    // 2. Real Bash run with Vault secret redaction
    const run = await platform.executor.triggerJob(SEED_JOB_IDS.healthCheck, { trigger: 'MANUAL' });
    const done = await platform.executor.waitForRunCompletion(run.id, 10_000);
    assert.equal(done.status, 'SUCCESS');
    assert.equal(done.exitCode, 0);

    const logs = platform.store.db
      .prepare('SELECT line FROM job_run_logs WHERE run_id = ?')
      .all(run.id) as Array<{ line: string }>;
    const fullLog = logs.map((l) => l.line).join('\n');
    assert.ok(fullLog.includes('[Monitor] Controllo completato con successo.'));
    assert.ok(fullLog.includes('***REDACTED***'));
    assert.ok(!fullLog.includes('cf_mon_demo_9f8a7b6c5d4e'));

    // 3. Real timeout process-group kill & anti-overlap lock
    const now = new Date().toISOString();
    platform.store.db
      .prepare(
        `INSERT INTO jobs (
          id, name, slug, description, tags_json, runtime, status, cron_expression, timezone,
          timeout_seconds, max_retries, retry_backoff_sec, concurrency_policy, expected_exit_code,
          secret_keys_json, current_version, script_body, created_at, updated_at
        ) VALUES ('job_sleep_test', 'Sleep Timeout Test', 'sleep-timeout-test', '', '[]', 'bash', 'ACTIVE', '0 0 * * *', 'UTC', 1, 0, 1, 'FORBID_OVERLAP', 0, '[]', 1, '#!/usr/bin/env bash\nsleep 10', ?, ?)`
      )
      .run(now, now);

    const slowRun = await platform.executor.triggerJob('job_sleep_test', { trigger: 'MANUAL' });
    // Immediately attempting overlapping run must fail with CONCURRENCY_CONFLICT
    await assert.rejects(
      () => platform.executor.triggerJob('job_sleep_test', { trigger: 'MANUAL' }),
      (err: Error & { code?: string }) => err.code === 'CONCURRENCY_CONFLICT'
    );

    const timedOut = await platform.executor.waitForRunCompletion(slowRun.id, 10_000);
    assert.equal(timedOut.status, 'TIMEOUT');
  } finally {
    platform.close();
  }
});

test('Webhook HMAC-SHA256 signing & SSRF outbound URL guard', async () => {
  const secret = 'whsec_test_signing_key_123';
  const payload = JSON.stringify({ event: 'job.failed', runId: 'run_1' });
  const sig = signWebhookPayload(secret, '1717240000', payload);
  assert.equal(verifyWebhookSignature(secret, sig, payload), true);
  assert.equal(verifyWebhookSignature('wrong_secret', sig, payload), false);

  await assert.rejects(() => assertSafeOutboundUrl('http://127.0.0.1:3000/admin'), /Blocked/);
  await assert.rejects(() => assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data/'), /Blocked/);
  await assert.rejects(() => assertSafeOutboundUrl('http://localhost/internal'), /Blocked/);
  await assert.rejects(() => assertSafeOutboundUrl('file:///etc/passwd'), /Blocked/);
});

test('API v1 envelope, RBAC enforcement, CSRF protection, and SHA-256 Audit Chain verification', async () => {
  const platform = createTestPlatform();
  const server = platform.app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Auditor login via demo-login
    const audResp = await fetch(`${baseUrl}/api/v1/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'auditor' }),
    });
    const audJson = (await audResp.json()) as {
      api_version: string;
      success: boolean;
      data: { sessionToken: string };
    };
    assert.equal(audJson.api_version, 'v1');
    assert.equal(audJson.success, true);

    // Auditor must be blocked (403) when attempting to create a job
    const forbiddenResp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${audJson.data.sessionToken}`,
      },
      body: JSON.stringify({
        name: 'Unauthorized Job',
        runtime: 'bash',
        cronExpression: '*/5 * * * *',
        scriptBody: 'echo hi',
      }),
    });
    assert.equal(forbiddenResp.status, 403);

    // 2. Admin login and verify audit chain
    const admResp = await fetch(`${baseUrl}/api/v1/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'platform_admin' }),
    });
    const admJson = (await admResp.json()) as {
      data: { sessionToken: string };
    };

    const verifyOk = await fetch(`${baseUrl}/api/v1/audit/verify`, {
      headers: { Authorization: `Bearer ${admJson.data.sessionToken}` },
    });
    const verifyOkJson = (await verifyOk.json()) as { data: { valid: boolean; totalRecords: number } };
    assert.equal(verifyOkJson.data.valid, true);
    assert.ok(verifyOkJson.data.totalRecords >= 2);

    // Tamper with an audit record directly in SQLite and verify chain detects tampering
    platform.store.db.prepare('UPDATE audit_logs SET action = ? WHERE id = 1').run('TAMPERED_ACTION');
    const verifyBroken = await fetch(`${baseUrl}/api/v1/audit/verify`, {
      headers: { Authorization: `Bearer ${admJson.data.sessionToken}` },
    });
    const verifyBrokenJson = (await verifyBroken.json()) as { data: { valid: boolean; brokenAtId: number } };
    assert.equal(verifyBrokenJson.data.valid, false);
    assert.equal(verifyBrokenJson.data.brokenAtId, 1);
  } finally {
    server.close();
    platform.close();
  }
});

test('Phase 1: Host path allowlist blocks traversal/system roots and Docker isolation falls back safely with explicit badge/logs', async () => {
  const { validateAllowedMountPaths } = await import('../server/security.js');

  // Dangerous paths must be rejected
  assert.throws(() => validateAllowedMountPaths('/etc/passwd', '/data/etc'), /forbidden/i);
  assert.throws(() => validateAllowedMountPaths('/var/run/docker.sock', '/data/sock'), /forbidden/i);
  assert.throws(() => validateAllowedMountPaths('/mnt/exports/../../etc', '/data/exp'), /traversal/i);
  assert.throws(() => validateAllowedMountPaths('C:\\Windows\\System32', '/data/win'), /forbidden/i);

  // Valid allowlist mount passes normalization
  const okMount = validateAllowedMountPaths('/mnt/nas/exports/', '/data/exports/');
  assert.equal(okMount.hostPath, '/mnt/nas/exports');
  assert.equal(okMount.containerPath, '/data/exports');

  const platform = createTestPlatform();
  const server = platform.app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const admResp = await fetch(`${baseUrl}/api/v1/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'platform_admin' }),
    });
    const { data: { sessionToken } } = (await admResp.json()) as { data: { sessionToken: string } };

    // Create Docker-isolated Bash job
    const createResp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({
        name: 'Docker Sandbox Fallback Probe',
        runtime: 'bash',
        cronExpression: '0 3 * * *',
        isolationMode: 'docker',
        containerImage: 'alpine:3.20',
        memoryLimitMb: 128,
        cpuLimit: 0.5,
        networkMode: 'none',
        timeoutSeconds: 60,
        allowedMountIds: ['mnt_demo_exports'],
        scriptBody: '#!/usr/bin/env bash\necho "sandbox-ok-payload"',
      }),
    });
    assert.equal(createResp.status, 201);
    const created = (await createResp.json()) as { data: { id: string; isolationMode: string; allowedMountIds: string[] } };
    assert.equal(created.data.isolationMode, 'docker');
    assert.deepEqual(created.data.allowedMountIds, ['mnt_demo_exports']);

    const run = await platform.executor.triggerJob(created.data.id, { trigger: 'MANUAL' });
    const done = await platform.executor.waitForRunCompletion(run.id, 60_000);
    assert.equal(done.status, 'SUCCESS');

    const hasDocker = platform.executor.detectContainerRuntime().available;
    if (!hasDocker) {
      assert.equal(done.executionMode, 'local-sandbox');
      assert.ok(done.fallbackReason && done.fallbackReason.includes('Docker/Podman daemon unavailable'));
    } else {
      assert.equal(done.executionMode, 'docker-ephemeral');
    }

    const logs = platform.store.db
      .prepare('SELECT line FROM job_run_logs WHERE run_id = ?')
      .all(run.id) as Array<{ line: string }>;
    const fullLog = logs.map((l) => l.line).join('\n');
    assert.ok(fullLog.includes('sandbox-ok-payload'));
    if (!hasDocker) {
      assert.ok(fullLog.includes('[SANDBOX FALLBACK]'));
    }
  } finally {
    server.close();
    platform.close();
  }
});

test('Phase 3 & 4: Remote On-Prem Agent E2E enrollment, dual-transport auto dispatch, secret redaction, and PowerShell job validation', async () => {
  const { claimAndExecuteOnce } = await import('../agent/worker.js');
  const platform = createTestPlatform();
  const server = platform.app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const admResp = await fetch(`${baseUrl}/api/v1/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'platform_admin' }),
    });
    const { data: { sessionToken } } = (await admResp.json()) as { data: { sessionToken: string } };

    // 1. Issue one-time enrollment token for lan-milano agent
    const tokenResp = await fetch(`${baseUrl}/api/v1/security/agents/enrollment-tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({ name: 'lan-milano-worker-01', tags: ['lan-milano', 'erp'], expiresHours: 12 }),
    });
    assert.equal(tokenResp.status, 201);
    const tokenJson = (await tokenResp.json()) as { data: { rawTokenOnce: string } };
    assert.ok(tokenJson.data.rawTokenOnce.startsWith('cf_enroll_'));

    // 2. Enroll remote agent
    const enrollResp = await fetch(`${baseUrl}/api/v1/agents/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enrollmentToken: tokenJson.data.rawTokenOnce,
        name: 'lan-milano-worker-01',
        osPlatform: 'linux',
        arch: 'x64',
        transportMode: 'https-sse',
      }),
    });
    assert.equal(enrollResp.status, 201);
    const enrollJson = (await enrollResp.json()) as { data: { agentTokenOnce: string; agent: { id: string } } };
    const agentToken = enrollJson.data.agentTokenOnce;
    assert.ok(agentToken.startsWith('cf_agent_'));

    // Reusing one-time enrollment token must be rejected
    const reuseResp = await fetch(`${baseUrl}/api/v1/agents/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enrollmentToken: tokenJson.data.rawTokenOnce }),
    });
    assert.equal(reuseResp.status, 401);

    // 3. Create remote-targeted job referencing Vault secret
    const jobResp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({
        name: 'Remote LAN ERP Sync',
        runtime: 'bash',
        cronExpression: '*/10 * * * *',
        targetAgentTag: 'lan-milano',
        secretKeys: ['MONITOR_API_SECRET'],
        scriptBody: '#!/usr/bin/env bash\necho "remote-agent-hello secret=$MONITOR_API_SECRET"',
      }),
    });
    assert.equal(jobResp.status, 201);
    const jobJson = (await jobResp.json()) as { data: { id: string } };

    // 4. Trigger job -> queued on dual transport (auto falls back to https-sse since NATS is offline)
    const run = await platform.executor.triggerJob(jobJson.data.id, { trigger: 'MANUAL' });
    assert.equal(run.status, 'QUEUED');
    assert.equal(run.executionMode, 'remote-agent');

    // 5. Real remote agent claims, executes, streams logs, and completes the run
    const claimed = await claimAndExecuteOnce(baseUrl, agentToken);
    assert.equal(claimed, true);

    const finished = platform.executor.getRunById(run.id);
    assert.ok(finished);
    assert.equal(finished.status, 'SUCCESS');
    assert.equal(finished.exitCode, 0);

    const logs = platform.store.db
      .prepare('SELECT line FROM job_run_logs WHERE run_id = ?')
      .all(run.id) as Array<{ line: string }>;
    const fullLog = logs.map((l) => l.line).join('\n');
    assert.ok(fullLog.includes('remote-agent-hello'));
    assert.ok(fullLog.includes('***REDACTED***'));
    assert.ok(!fullLog.includes('cf_mon_demo_9f8a7b6c5d4e'));

    // 6. Verify PowerShell runtime job creation (Phase 4)
    const pwshResp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({
        name: 'Windows IIS Log Archive',
        runtime: 'powershell',
        cronExpression: '0 2 * * *',
        targetAgentTag: 'win-erp',
        scriptBody: 'Write-Output "PowerShell job ready"',
      }),
    });
    assert.equal(pwshResp.status, 201);
    const pwshJson = (await pwshResp.json()) as { data: { runtime: string; targetAgentTag: string } };
    assert.equal(pwshJson.data.runtime, 'powershell');
    assert.equal(pwshJson.data.targetAgentTag, 'win-erp');
  } finally {
    server.close();
    platform.close();
  }
});

test('Phase 5: Zero-Python native connectors (Zip/Rename/SFTP/Email), path confinement, distribution API & brand icons', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');

  // 1. Verify generated brand icon binary assets (ICO, PNG, BMP)
  const icoBuf = fs.readFileSync(path.join(process.cwd(), 'installer/assets/cronforge.ico'));
  assert.ok(icoBuf.length > 1000);
  assert.equal(icoBuf.readUInt16LE(0), 0);
  assert.equal(icoBuf.readUInt16LE(2), 1); // ICO type

  const pngBuf = fs.readFileSync(path.join(process.cwd(), 'installer/assets/cronforge-icon-1024.png'));
  assert.equal(pngBuf.subarray(0, 4).toString('hex'), '89504e47');

  const bmpBuf = fs.readFileSync(path.join(process.cwd(), 'installer/assets/cronforge-wizard-sidebar.bmp'));
  assert.equal(bmpBuf.subarray(0, 2).toString('ascii'), 'BM');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-native-test-'));
  const srcDir = path.join(tmpRoot, 'invoices');
  const outDir = path.join(tmpRoot, 'archives');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'fattura_001.txt'), 'Importo: 1200 EUR\n');
  fs.writeFileSync(path.join(srcDir, 'fattura_002.txt'), 'Importo: 850 EUR\n');

  const platform = createTestPlatform();
  const server = platform.app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const admResp = await fetch(`${baseUrl}/api/v1/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'platform_admin' }),
    });
    const { data: { sessionToken } } = (await admResp.json()) as { data: { sessionToken: string } };
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` };

    // 2. Register allowlisted temp mount (rw)
    const mountResp = await fetch(`${baseUrl}/api/v1/security/mounts`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Native Connector Test Sandbox',
        hostPath: tmpRoot,
        containerPath: '/data/native-test',
        accessMode: 'rw',
      }),
    });
    assert.equal(mountResp.status, 201);
    const mountJson = (await mountResp.json()) as { data: { id: string } };

    // 3. Real zero-Python native_files archive_zip execution
    const zipPath = path.join(outDir, 'fatture-backup.zip');
    const zipJobResp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Zero-Python Zip Backup',
        runtime: 'native_files',
        cronExpression: '0 2 * * *',
        allowedMountIds: [mountJson.data.id],
        scriptBody: JSON.stringify({
          operation: 'archive_zip',
          sourcePath: srcDir,
          destinationPath: outDir,
          archiveName: 'fatture-backup.zip',
          computeSha256: true,
        }),
      }),
    });
    assert.equal(zipJobResp.status, 201);
    const zipJob = (await zipJobResp.json()) as { data: { id: string } };

    const zipRun = await platform.executor.triggerJob(zipJob.data.id, { trigger: 'MANUAL' });
    const zipDone = await platform.executor.waitForRunCompletion(zipRun.id, 10_000);
    assert.equal(zipDone.status, 'SUCCESS');
    assert.equal(zipDone.executionMode, 'native-connector');
    assert.ok(fs.existsSync(zipPath));
    assert.ok(fs.statSync(zipPath).size > 50);

    // 4. Native batch rename inside allowlisted path
    const renameJobResp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Zero-Python Batch Rename',
        runtime: 'native_files',
        cronExpression: '0 3 * * *',
        allowedMountIds: [mountJson.data.id],
        scriptBody: JSON.stringify({
          operation: 'rename_batch',
          sourcePath: srcDir,
          filePattern: 'fattura_*.txt',
          renameTemplate: 'archiviata_{name}{ext}',
        }),
      }),
    });
    assert.equal(renameJobResp.status, 201);
    const renameJob = (await renameJobResp.json()) as { data: { id: string } };
    const renameRun = await platform.executor.triggerJob(renameJob.data.id, { trigger: 'MANUAL' });
    const renameDone = await platform.executor.waitForRunCompletion(renameRun.id, 10_000);
    assert.equal(renameDone.status, 'SUCCESS');
    assert.ok(fs.existsSync(path.join(srcDir, 'archiviata_fattura_001.txt')));

    // 5. Path outside allowlist must be blocked cleanly at execution time
    const escapeJobResp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Forbidden Path Probe',
        runtime: 'native_files',
        cronExpression: '0 4 * * *',
        allowedMountIds: [mountJson.data.id],
        scriptBody: JSON.stringify({
          operation: 'list_files',
          sourcePath: '/etc',
        }),
      }),
    });
    assert.equal(escapeJobResp.status, 201);
    const escapeJob = (await escapeJobResp.json()) as { data: { id: string } };
    const escapeRun = await platform.executor.triggerJob(escapeJob.data.id, { trigger: 'MANUAL' });
    const escapeDone = await platform.executor.waitForRunCompletion(escapeRun.id, 10_000);
    assert.equal(escapeDone.status, 'FAILED');

    // 6. Cloud metadata SSRF & Email CRLF header injection must be blocked on job creation
    const ssrfSftp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Blocked SFTP Metadata',
        runtime: 'native_sftp',
        cronExpression: '0 5 * * *',
        scriptBody: JSON.stringify({
          operation: 'list_remote',
          host: '169.254.169.254',
          port: 22,
          username: 'root',
          remotePath: '/',
        }),
      }),
    });
    assert.equal(ssrfSftp.status, 400);

    const crlfEmail = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Blocked CRLF Email',
        runtime: 'native_email',
        cronExpression: '0 5 * * *',
        scriptBody: JSON.stringify({
          to: 'admin@example.com\r\nBcc: leak@evil.test',
          subject: 'Report',
          bodyText: 'Body',
        }),
      }),
    });
    assert.equal(crlfEmail.status, 400);

    // 7. Store SMTP Vault credentials and execute valid native_email dry-run
    for (const [keyName, value] of [
      ['SMTP_HOST', 'smtp.example.com'],
      ['SMTP_USER', 'ops@example.com'],
      ['SMTP_PASS', 'smtp_secret_pass_999'],
    ]) {
      const secResp = await fetch(`${baseUrl}/api/v1/secrets`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ keyName, value, description: 'Test SMTP secret' }),
      });
      assert.equal(secResp.status, 201);
    }

    const emailDryResp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Valid Native Email DryRun',
        runtime: 'native_email',
        cronExpression: '0 6 * * *',
        secretKeys: ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'],
        scriptBody: JSON.stringify({
          to: 'finance@example.com',
          subject: 'Backup Report',
          bodyText: 'Daily summary attached.',
          attachMode: 'none',
        }),
      }),
    });
    assert.equal(emailDryResp.status, 201);
    const emailJob = (await emailDryResp.json()) as { data: { id: string } };
    const emailRun = await platform.executor.triggerJob(emailJob.data.id, { trigger: 'MANUAL', dryRun: true });
    const emailDone = await platform.executor.waitForRunCompletion(emailRun.id, 10_000);
    assert.equal(emailDone.status, 'SUCCESS');
    assert.equal(emailDone.executionMode, 'native-connector');

    // 8. Distribution settings GET / PUT persistence & validation
    const badDist = await fetch(`${baseUrl}/api/v1/security/distribution`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ githubRepo: 'invalid repo name!!!' }),
    });
    assert.equal(badDist.status, 400);

    const okDist = await fetch(`${baseUrl}/api/v1/security/distribution`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        githubRepo: 'acme-corp/cronforge-enterprise',
        releaseTag: 'v1.3.0',
        dockerImage: 'ghcr.io/acme-corp/cronforge-enterprise',
        defaultInstallMode: 'full',
        defaultControlPlanePort: 3443,
      }),
    });
    assert.equal(okDist.status, 200);
    const distJson = (await okDist.json()) as { data: { githubRepo: string; releaseTag: string; defaultControlPlanePort: number } };
    assert.equal(distJson.data.githubRepo, 'acme-corp/cronforge-enterprise');
    assert.equal(distJson.data.releaseTag, 'v1.3.0');
    assert.equal(distJson.data.defaultControlPlanePort, 3443);
  } finally {
    server.close();
    platform.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Phase 6 Security Hardening: cross-agent ownership, malformed cookies, symlink ancestor confinement, and scrubbed agent env', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { resolveConfinedLocalPath } = await import('../server/nativeConnectors.js');
  const { claimAndExecuteOnce } = await import('../agent/worker.js');

  // 1. Symlinked ancestor inside allowlist targeting a non-existent file outside allowlist must be blocked
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-sym-base-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-sym-out-'));
  const escapeLink = path.join(baseDir, 'escaped-subdir');
  fs.symlinkSync(outsideDir, escapeLink);
  try {
    assert.throws(
      () =>
        resolveConfinedLocalPath(
          path.join(escapeLink, 'new-archive.zip'),
          [{ hostPath: baseDir, accessMode: 'rw' }],
          true
        ),
      /Symlink escape blocked/i
    );
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }

  const platform = createTestPlatform();
  const server = platform.app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 2. Malformed percent-encoded cookie must not cause HTTP 500
    const badCookieResp = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Cookie: 'cf_session=%E0%A4%A; broken=%ZZ' },
    });
    assert.equal(badCookieResp.status, 401);

    // 3. Cross-agent run log/completion tampering must be blocked (403)
    const admResp = await fetch(`${baseUrl}/api/v1/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'platform_admin' }),
    });
    const { data: { sessionToken } } = (await admResp.json()) as { data: { sessionToken: string } };
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` };

    const enrollAgent = async (name: string, tag: string) => {
      const tokRes = await fetch(`${baseUrl}/api/v1/security/agents/enrollment-tokens`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ name, tags: [tag], expiresHours: 2 }),
      });
      const tok = ((await tokRes.json()) as { data: { rawTokenOnce: string } }).data.rawTokenOnce;
      const enrRes = await fetch(`${baseUrl}/api/v1/agents/enroll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enrollmentToken: tok, name, osPlatform: 'linux', arch: 'x64' }),
      });
      return ((await enrRes.json()) as { data: { agentTokenOnce: string } }).data.agentTokenOnce;
    };

    const tokenA = await enrollAgent('agent-alpha', 'zone-a');
    const tokenB = await enrollAgent('agent-beta', 'zone-b');

    const jobResp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Env Scrub & Ownership Probe',
        runtime: 'bash',
        cronExpression: '0 0 * * *',
        targetAgentTag: 'zone-a',
        scriptBody: '#!/usr/bin/env bash\necho "TOKEN_LEAK=${CRONFORGE_AGENT_TOKEN:-CLEAN}"',
      }),
    });
    const jobId = ((await jobResp.json()) as { data: { id: string } }).data.id;
    const run = await platform.executor.triggerJob(jobId, { trigger: 'MANUAL' });

    // Agent B tries to inject logs and force-complete Agent A's queued/claimed run
    const spoofLogResp = await fetch(`${baseUrl}/api/v1/agents/runs/${run.id}/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ entries: [{ stream: 'stdout', line: 'spoofed' }] }),
    });
    assert.equal(spoofLogResp.status, 403);

    const spoofCompleteResp = await fetch(`${baseUrl}/api/v1/agents/runs/${run.id}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ status: 'SUCCESS', exitCode: 0, durationMs: 5 }),
    });
    assert.equal(spoofCompleteResp.status, 403);

    // 4. Agent A claims & executes with CRONFORGE_AGENT_TOKEN set in host env; child script must see CLEAN
    const prevEnvToken = process.env.CRONFORGE_AGENT_TOKEN;
    process.env.CRONFORGE_AGENT_TOKEN = 'cf_agent_should_never_leak_12345';
    try {
      const claimed = await claimAndExecuteOnce(baseUrl, tokenA);
      assert.equal(claimed, true);
    } finally {
      if (prevEnvToken === undefined) delete process.env.CRONFORGE_AGENT_TOKEN;
      else process.env.CRONFORGE_AGENT_TOKEN = prevEnvToken;
    }

    const logs = platform.store.db
      .prepare('SELECT line FROM job_run_logs WHERE run_id = ?')
      .all(run.id) as Array<{ line: string }>;
    const fullLog = logs.map((l) => l.line).join('\n');
    assert.ok(fullLog.includes('TOKEN_LEAK=CLEAN'));
    assert.ok(!fullLog.includes('cf_agent_should_never_leak_12345'));
  } finally {
    server.close();
    platform.close();
  }
});




test('Seeded sandbox policy uses the single source of default container images', async () => {
  const { DEFAULT_SANDBOX_IMAGES } = await import('../server/types.js');
  const platform = createTestPlatform();
  try {
    const policy = platform.store.getSetting<{ defaultImages: Record<string, string> }>('sandbox_policy', {
      defaultImages: {},
    });
    assert.deepEqual(policy.defaultImages, { ...DEFAULT_SANDBOX_IMAGES });
    assert.equal(DEFAULT_SANDBOX_IMAGES.node, 'node:26-slim');
  } finally {
    platform.close();
  }
});

test('One product version: package.json drives the server, the rust-runner crate and the distribution defaults', async () => {
  const fs = await import('node:fs');
  const { CRONFORGE_RELEASE_TAG, CRONFORGE_VERSION, defaultDistributionConfig } = await import('../server/version.js');
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string };
  const cargoVersion = /^version = "([^"]+)"/m.exec(fs.readFileSync('rust-runner/Cargo.toml', 'utf8'))?.[1];

  assert.equal(CRONFORGE_VERSION, pkg.version);
  assert.equal(cargoVersion, pkg.version, 'rust-runner/Cargo.toml must carry the product version (release.yml checks it)');
  assert.equal(CRONFORGE_RELEASE_TAG, `v${pkg.version}`);

  const platform = createTestPlatform();
  try {
    const distribution = platform.store.getSetting<{ releaseTag: string }>('distribution', { releaseTag: '' });
    assert.equal(distribution.releaseTag, CRONFORGE_RELEASE_TAG);
    assert.deepEqual(distribution, defaultDistributionConfig());
  } finally {
    platform.close();
  }
});
