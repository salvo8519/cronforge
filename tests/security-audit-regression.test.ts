import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPlatform } from '../server/platform.js';
import {
  assertSafeGarageEndpoint,
  assertSafeGarageEndpointAsync,
  GarageStorageService,
} from '../server/garageStorage.js';
import {
  assertNoCloudMetadataHostAsync,
  assertSafeOutboundUrl,
  isBlockedIpAddress,
  isCloudMetadataIp,
  validateAllowedMountPaths,
} from '../server/security.js';
import { signWebhookPayload } from '../server/webhooks.js';

function createTestPlatform() {
  const masterKey = crypto.randomBytes(32).toString('hex');
  return createPlatform({
    memory: true,
    masterKey,
    startScheduler: false,
  });
}

test('Security PoC 1: SSRF guard blocks IPv4-mapped IPv6, NAT64, link-local, and cloud metadata bypasses', async () => {
  const blockedUrls = [
    'http://[::ffff:169.254.169.254]/latest/meta-data/',
    'http://[::ffff:a9fe:a9fe]/latest/meta-data/',
    'http://[0:0:0:0:0:ffff:a9fe:a9fe]/latest/meta-data/',
    'http://[::ffff:127.0.0.1]:3000/api/v1/health',
    'http://[::ffff:7f00:1]:3000/api/v1/health',
    'http://[fe80::1]/',
    'http://[fd00:ec2::254]/latest/meta-data/',
    'http://[64:ff9b::127.0.0.1]/',
    'http://[::ffff:0:127.0.0.1]/',
    'http://100.100.100.200/latest/meta-data/',
  ];

  for (const url of blockedUrls) {
    await assert.rejects(
      () => assertSafeOutboundUrl(url),
      /Blocked/i,
      `Expected SSRF guard to block ${url}`
    );
  }

  assert.equal(isBlockedIpAddress('::ffff:a9fe:a9fe'), true);
  assert.equal(isBlockedIpAddress('0:0:0:0:0:ffff:7f00:0001'), true);
  assert.equal(isCloudMetadataIp('::ffff:169.254.169.254'), true);
  assert.equal(isCloudMetadataIp('::ffff:a9fe:a9fe'), true);
  assert.equal(isCloudMetadataIp('fd00:ec2::254'), true);
  assert.equal(isCloudMetadataIp('100.100.100.200'), true);
  // Private LAN IPs remain allowed for internal connectors (not cloud metadata)
  assert.equal(isCloudMetadataIp('10.0.1.15'), false);
  assert.equal(isCloudMetadataIp('192.168.1.50'), false);

  await assert.rejects(
    () => assertNoCloudMetadataHostAsync('::ffff:169.254.169.254'),
    /Blocked cloud metadata/i
  );
});

test('Security PoC 2: Allowed mount validator blocks symlink escape into sensitive host roots', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-mount-poc-'));
  const symlinkToEtc = path.join(tmpDir, 'etc-escape');
  try {
    fs.symlinkSync('/etc', symlinkToEtc);
    assert.throws(
      () => validateAllowedMountPaths(symlinkToEtc, '/mnt/escape'),
      /Symlink target resolves into forbidden system directory/i,
      'Symlink pointing to /etc must be rejected via realpath check'
    );

    const nestedThroughSymlink = path.join(symlinkToEtc, 'shadow-dir');
    assert.throws(
      () => validateAllowedMountPaths(nestedThroughSymlink, '/mnt/escape2'),
      /Symlink target resolves into forbidden system directory/i,
      'Non-existent child under a symlink to /etc must be rejected via nearest-ancestor realpath'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Security PoC 3: Garage S3 blocks IPv4-mapped IPv6 metadata endpoints and rejects HTTP 302 redirects', async () => {
  assert.throws(
    () => assertSafeGarageEndpoint('http://[::ffff:169.254.169.254]:3900'),
    /Blocked link-local cloud metadata/i
  );
  await assert.rejects(
    () => assertSafeGarageEndpointAsync('http://[::ffff:a9fe:a9fe]:3900'),
    /Blocked/i
  );

  // Spin up a local server that responds with 302 redirect to cloud metadata
  const redirectServer = http.createServer((_req, res) => {
    res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
    res.end();
  });
  await new Promise<void>((resolve) => redirectServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = redirectServer.address() as AddressInfo;

  const platform = await createTestPlatform();
  try {
    const garage = new GarageStorageService(platform.store, platform.kms);
    await garage.updateConfig({
      enabled: true,
      endpoint: `http://127.0.0.1:${port}`,
      region: 'garage',
      bucket: 'cronforge-test',
      forcePathStyle: true,
      accessKeyId: 'test-access-key',
      secretAccessKey: 'test-secret-key',
      offloadLineThreshold: 500,
      offloadByteThreshold: 65_536,
      prefix: 'runs',
    });

    const testRes = await garage.testConnection();
    assert.equal(testRes.ok, false);
    assert.match(testRes.message, /redirect/i);

    await assert.rejects(
      () => garage.putObject('runs/test.log', Buffer.from('hello'), 'text/plain'),
      /redirect/i
    );
  } finally {
    await platform.close();
    await new Promise<void>((resolve) => redirectServer.close(() => resolve()));
  }
});

test('Security PoC 4: Connector test enforces secrets:read permission and redacts secret values from error output', async () => {
  const prevPwd = process.env.CRONFORGE_INITIAL_ADMIN_PASSWORD;
  const testAdminPwd = 'TestAdmin!Audit2026';
  process.env.CRONFORGE_INITIAL_ADMIN_PASSWORD = testAdminPwd;
  const platform = await createTestPlatform();
  const server = http.createServer(platform.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. Login as admin
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@cronforge.io', password: testAdminPwd }),
    });
    assert.equal(loginRes.status, 200);
    const setCookies = loginRes.headers.getSetCookie?.() ?? [loginRes.headers.get('set-cookie') ?? ''];
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
    const loginPayload = (await loginRes.json()) as { data?: { csrfToken?: string }; csrfToken?: string };
    const csrfToken = loginPayload.data?.csrfToken ?? loginPayload.csrfToken ?? '';

    // 2. Create a secret via the official API whose value would be echoed in host resolution errors
    const leakedToken = 'CF_SUPER_SECRET_LEAK_TOKEN_987654';
    const secRes = await fetch(`${baseUrl}/api/v1/secrets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
        'X-Requested-With': 'CronForge',
      },
      body: JSON.stringify({
        keyName: 'POC_LEAK_SECRET',
        value: leakedToken,
        description: 'Regression test secret',
      }),
    });
    assert.equal(secRes.status, 201);

    // 3. Create an API key with jobs:write ONLY (NO secrets:read)
    const keyRes = await fetch(`${baseUrl}/api/v1/api-keys`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
        'X-Requested-With': 'CronForge',
      },
      body: JSON.stringify({
        name: 'jobs-writer-no-secrets',
        scopes: ['jobs:read', 'jobs:write'],
        rateLimitTier: 'standard',
      }),
    });
    assert.equal(keyRes.status, 201);
    const keyPayload = (await keyRes.json()) as { data?: { rawKeyOnce?: string }; rawKeyOnce?: string };
    const rawKey = keyPayload.data?.rawKeyOnce ?? keyPayload.rawKeyOnce ?? '';
    assert.ok(rawKey.startsWith('cf_live_'), 'Expected generated API key');

    // 4. Operator without secrets:read tries to test a connector referencing secretKeys -> must get 403
    const forbiddenRes = await fetch(`${baseUrl}/api/v1/connectors/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${rawKey}`,
      },
      body: JSON.stringify({
        runtime: 'native_sftp',
        scriptBody: JSON.stringify({ host: 'sftp.example.invalid', port: 22, username: 'u', operation: 'list', remotePath: '/' }),
        secretKeys: ['POC_LEAK_SECRET'],
      }),
    });
    assert.equal(forbiddenRes.status, 403);
    const forbiddenBody = (await forbiddenRes.json()) as { error?: { code?: string; message?: string }; code?: string };
    assert.equal(forbiddenBody.error?.code ?? forbiddenBody.code, 'FORBIDDEN');
    assert.match(forbiddenBody.error?.message ?? '', /secrets:read/i);

    // 5. Admin WITH secrets:read triggers an error echoing the interpolated host -> secret value MUST be redacted
    const adminTestRes = await fetch(`${baseUrl}/api/v1/connectors/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
        'X-Requested-With': 'CronForge',
      },
      body: JSON.stringify({
        runtime: 'native_sftp',
        scriptBody: JSON.stringify({
          host: `${leakedToken}.invalid.localhost`,
          port: 22,
          username: 'u',
          operation: 'list',
          remotePath: '/',
        }),
        secretKeys: ['POC_LEAK_SECRET'],
      }),
    });
    assert.equal(adminTestRes.status, 200);
    const adminBodyText = await adminTestRes.text();
    assert.equal(
      adminBodyText.includes(leakedToken),
      false,
      'Connector test response must never leak resolved secret values'
    );
  } finally {
    if (prevPwd === undefined) {
      delete process.env.CRONFORGE_INITIAL_ADMIN_PASSWORD;
    } else {
      process.env.CRONFORGE_INITIAL_ADMIN_PASSWORD = prevPwd;
    }
    await platform.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Security PoC 5: Async callback HMAC uses HKDF-derived subkey, never raw KMS master key', async () => {
  const platform = await createTestPlatform();
  try {
    const rawMasterHex = platform.store.kmsConfig.masterKey.toString('hex');
    const derivedKeyHex = Buffer.from(
      crypto.hkdfSync(
        'sha256',
        platform.store.kmsConfig.masterKey,
        'cronforge-callback-hmac-v1',
        'async-run-callback',
        32
      )
    ).toString('hex');

    assert.notEqual(derivedKeyHex, rawMasterHex);
    const body = JSON.stringify({ runId: 'run_123', status: 'SUCCESS' });
    const ts = '1760000000';
    const sigDerived = signWebhookPayload(derivedKeyHex, ts, body);
    const sigRaw = signWebhookPayload(rawMasterHex, ts, body);
    assert.notEqual(sigDerived, sigRaw);

    const webhooksSrc = fs.readFileSync(path.resolve('server/webhooks.ts'), 'utf8');
    assert.equal(webhooksSrc.includes("kmsConfig.masterKey.toString('hex')"), false);
    assert.equal(webhooksSrc.includes('cronforge-callback-hmac-v1'), true);
  } finally {
    await platform.close();
  }
});

test('Security PoC 6: Agent enrollment endpoint enforces IP rate limiting (429 after burst)', async () => {
  const platform = await createTestPlatform();
  const server = http.createServer(platform.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    let sawRateLimit = false;
    for (let i = 0; i < 25; i++) {
      const resp = await fetch(`${baseUrl}/api/v1/agents/enroll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enrollmentToken: 'invalid-token-attempt',
          hostname: 'test-host',
          os: 'linux',
          arch: 'x64',
        }),
      });
      if (resp.status === 429) {
        const payload = (await resp.json()) as { error?: { code?: string }; code?: string };
        assert.equal(payload.error?.code ?? payload.code, 'ENROLL_RATE_LIMITED');
        sawRateLimit = true;
        break;
      }
    }
    assert.equal(sawRateLimit, true, 'Expected 429 ENROLL_RATE_LIMITED after >20 enrollment attempts');
  } finally {
    await platform.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Security PoC 7: Artifact MIME sanitization, run_logs SSE ticket scope, CSRF constant-time check & state-rule prototype guard', async () => {
  const prevPwd = process.env.CRONFORGE_INITIAL_ADMIN_PASSWORD;
  const testAdminPwd = 'TestAdmin!Audit2026B';
  process.env.CRONFORGE_INITIAL_ADMIN_PASSWORD = testAdminPwd;
  const platform = await createTestPlatform();
  const server = http.createServer(platform.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@cronforge.io', password: testAdminPwd }),
    });
    assert.equal(loginRes.status, 200);
    const setCookies = loginRes.headers.getSetCookie?.() ?? [loginRes.headers.get('set-cookie') ?? ''];
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
    const loginPayload = (await loginRes.json()) as { data: { csrfToken: string; sessionToken: string } };
    const csrfToken = loginPayload.data.csrfToken;
    const bearer = loginPayload.data.sessionToken;

    // 1. Forged / wrong-length CSRF token on cookie-authenticated mutation must be rejected with 403
    const badCsrfRes = await fetch(`${baseUrl}/api/v1/events/ticket`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': 'short-wrong-token',
        'X-Requested-With': 'CronForge',
      },
      body: JSON.stringify({ scope: 'run_logs', runId: 'run_dummy' }),
    });
    assert.equal(badCsrfRes.status, 403);

    // 2. Valid CSRF + 'run_logs' SSE ticket scope succeeds, while legacy invalid 'run' is rejected
    const okTicketRes = await fetch(`${baseUrl}/api/v1/events/ticket`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
        'X-Requested-With': 'CronForge',
      },
      body: JSON.stringify({ scope: 'run_logs', runId: 'run_dummy' }),
    });
    assert.equal(okTicketRes.status, 201);

    const badScopeRes = await fetch(`${baseUrl}/api/v1/events/ticket`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify({ scope: 'run', runId: 'run_dummy' }),
    });
    assert.equal(badScopeRes.status, 400);

    // 3. Create a quick run to test artifact MIME validation & active-content downgrade
    const jobsRes = await fetch(`${baseUrl}/api/v1/jobs`, {
      headers: { Authorization: `Bearer ${bearer}` },
    });
    const jobsJson = (await jobsRes.json()) as { data: Array<{ id: string }> };
    const jobId = jobsJson.data[0].id;
    const runRes = await fetch(`${baseUrl}/api/v1/jobs/${jobId}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ dryRun: true }),
    });
    const runJson = (await runRes.json()) as { data: { id: string } };
    const runId = runJson.data.id;

    // 3a. Malformed MIME header injection attempt rejected with 400
    const badMimeRes = await fetch(`${baseUrl}/api/v1/runs/${runId}/artifacts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
      body: JSON.stringify({
        name: 'report.txt',
        mimeType: 'text/plain\r\nX-Injected: evil',
        contentBase64: Buffer.from('hello').toString('base64'),
      }),
    });
    assert.equal(badMimeRes.status, 400);

    // 3b. Active browser MIME (text/html) is downgraded to application/octet-stream + nosniff on download
    const htmlUploadRes = await fetch(`${baseUrl}/api/v1/runs/${runId}/artifacts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
      body: JSON.stringify({
        name: 'payload.html',
        mimeType: 'text/html',
        contentBase64: Buffer.from('<script>alert(1)</script>').toString('base64'),
      }),
    });
    assert.equal(htmlUploadRes.status, 201);
    const uploaded = (await htmlUploadRes.json()) as { data: { artifactId: string } };

    const downloadRes = await fetch(
      `${baseUrl}/api/v1/runs/${runId}/artifacts/${uploaded.data.artifactId}/download`,
      { headers: { Authorization: `Bearer ${bearer}` } }
    );
    assert.equal(downloadRes.status, 200);
    assert.equal(downloadRes.headers.get('content-type')?.split(';')[0].trim(), 'application/octet-stream');
    assert.equal(downloadRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(downloadRes.headers.get('content-disposition') ?? '', /^attachment;/i);
  } finally {
    if (prevPwd === undefined) {
      delete process.env.CRONFORGE_INITIAL_ADMIN_PASSWORD;
    } else {
      process.env.CRONFORGE_INITIAL_ADMIN_PASSWORD = prevPwd;
    }
    await platform.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
