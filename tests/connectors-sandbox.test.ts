import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import ssh2 from 'ssh2';
import { testConnectorConnection } from '../server/nativeConnectors.js';
import { createPlatform, type PlatformContext } from '../server/platform.js';

interface CapturedMail {
  mailFrom: string;
  rcptTo: string[];
  rawData: string;
}

/** Minimal RFC 5321 SMTP test server enforcing AUTH PLAIN (mirrors authenticated Mailpit). */
function startTestSmtpServer(expectedUser: string, expectedPass: string) {
  const messages: CapturedMail[] = [];
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    let inData = false;
    let dataBuf = '';
    let authed = false;
    let mailFrom = '';
    let rcptTo: string[] = [];

    socket.write('220 mailpit-sandbox.local ESMTP Mailpit\r\n');

    socket.on('data', (chunk: string) => {
      buffer += chunk;
      while (buffer.length > 0) {
        if (inData) {
          const endIdx = buffer.indexOf('\r\n.\r\n');
          if (endIdx === -1) {
            dataBuf += buffer;
            buffer = '';
            return;
          }
          dataBuf += buffer.slice(0, endIdx);
          buffer = buffer.slice(endIdx + 5);
          inData = false;
          messages.push({ mailFrom, rcptTo: [...rcptTo], rawData: dataBuf });
          dataBuf = '';
          mailFrom = '';
          rcptTo = [];
          socket.write('250 2.0.0 Ok: queued\r\n');
          continue;
        }

        const nl = buffer.indexOf('\r\n');
        if (nl === -1) return;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const upper = line.toUpperCase();

        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
          socket.write('250-mailpit-sandbox.local\r\n250-AUTH PLAIN\r\n250 SIZE 10485760\r\n');
        } else if (upper.startsWith('AUTH PLAIN ')) {
          const b64 = line.slice(11).trim();
          const decoded = Buffer.from(b64, 'base64').toString('utf8');
          const parts = decoded.split('\0');
          const user = parts[1] ?? '';
          const pass = parts[2] ?? '';
          if (user === expectedUser && pass === expectedPass) {
            authed = true;
            socket.write('235 2.7.0 Authentication successful\r\n');
          } else {
            socket.write('535 5.7.8 Authentication credentials invalid\r\n');
          }
        } else if (upper.startsWith('MAIL FROM:')) {
          if (!authed) {
            socket.write('530 5.7.0 Authentication required\r\n');
          } else {
            mailFrom = line.slice(10).trim();
            socket.write('250 2.1.0 Ok\r\n');
          }
        } else if (upper.startsWith('RCPT TO:')) {
          if (!authed) {
            socket.write('530 5.7.0 Authentication required\r\n');
          } else {
            rcptTo.push(line.slice(8).trim());
            socket.write('250 2.1.5 Ok\r\n');
          }
        } else if (upper === 'DATA') {
          if (!authed) {
            socket.write('530 5.7.0 Authentication required\r\n');
          } else {
            inData = true;
            dataBuf = '';
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          }
        } else if (upper === 'RSET' || upper === 'NOOP') {
          socket.write('250 2.0.0 Ok\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        } else {
          socket.write('502 5.5.2 Command not implemented\r\n');
        }
      }
    });
  });

  return new Promise<{ server: net.Server; port: number; messages: CapturedMail[] }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, port, messages });
    });
  });
}

/** Minimal real SSH2 SFTP server backed by a temporary directory (mirrors SFTPGo). */
function startTestSftpServer(expectedUser: string, expectedPass: string, rootDir: string) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });

  const { STATUS_CODE } = ssh2.utils.sftp;
  const openFiles = new Map<string, { fd: number; fullPath: string }>();

  const toSafePath = (remotePath: string) => {
    const clean = path.posix.normalize(`/${remotePath}`).replace(/^\/+/, '');
    return path.join(rootDir, clean);
  };

  const server = new ssh2.Server({ hostKeys: [privateKey] }, (client) => {
    // Clients intentionally abort SSH handshakes during MITM fingerprint-pinning tests.
    client.on('error', () => {});
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === expectedUser && ctx.password === expectedPass) {
        ctx.accept();
      } else {
        ctx.reject(['password']);
      }
    });

    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('sftp', (acceptSftp) => {
          const sftp = acceptSftp();

          const handleStat = (reqid: number, p: string) => {
            try {
              const st = fs.statSync(toSafePath(p));
              sftp.attrs(reqid, {
                mode: st.mode,
                uid: st.uid,
                gid: st.gid,
                size: st.size,
                atime: Math.floor(st.atimeMs / 1000),
                mtime: Math.floor(st.mtimeMs / 1000),
              });
            } catch {
              sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
            }
          };

          sftp.on('REALPATH', (reqid, p) => {
            const norm = path.posix.normalize(p || '/');
            sftp.name(reqid, [{ filename: norm, longname: norm, attrs: { mode: 0o040755, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 } }]);
          });

          sftp.on('STAT', handleStat);
          sftp.on('LSTAT', handleStat);

          sftp.on('MKDIR', (reqid, p) => {
            try {
              fs.mkdirSync(toSafePath(p), { recursive: true });
              sftp.status(reqid, STATUS_CODE.OK);
            } catch {
              sftp.status(reqid, STATUS_CODE.FAILURE);
            }
          });

          sftp.on('OPEN', (reqid, filename, flags) => {
            try {
              const fullPath = toSafePath(filename);
              fs.mkdirSync(path.dirname(fullPath), { recursive: true });
              const writeFlag = (flags & ssh2.utils.sftp.OPEN_MODE.WRITE) !== 0;
              const fd = fs.openSync(fullPath, writeFlag ? 'w' : 'r');
              const handle = crypto.randomBytes(4);
              openFiles.set(handle.toString('hex'), { fd, fullPath });
              sftp.handle(reqid, handle);
            } catch {
              sftp.status(reqid, STATUS_CODE.FAILURE);
            }
          });

          sftp.on('WRITE', (reqid, handle, offset, data) => {
            const entry = openFiles.get(handle.toString('hex'));
            if (!entry) {
              sftp.status(reqid, STATUS_CODE.FAILURE);
              return;
            }
            try {
              fs.writeSync(entry.fd, data, 0, data.length, offset);
              sftp.status(reqid, STATUS_CODE.OK);
            } catch {
              sftp.status(reqid, STATUS_CODE.FAILURE);
            }
          });

          sftp.on('CLOSE', (reqid, handle) => {
            const key = handle.toString('hex');
            const entry = openFiles.get(key);
            if (entry) {
              try {
                fs.closeSync(entry.fd);
              } catch {
                // ignore
              }
              openFiles.delete(key);
            }
            sftp.status(reqid, STATUS_CODE.OK);
          });
        });
      });
    });
  });

  return new Promise<{ server: ssh2.Server; port: number }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, port });
    });
  });
}

describe('Connector Sandbox E2E (SMTP / Mailpit & SFTP / SFTPGo) + Dev-Tools Security', () => {
  let platform: PlatformContext;
  let apiServer: http.Server;
  let baseUrl = '';
  let adminToken = '';
  let tmpDir = '';
  let exportDir = '';
  let sftpRoot = '';
  let smtpHandle: { server: net.Server; port: number; messages: CapturedMail[] };
  let sftpHandle: { server: ssh2.Server; port: number };

  const smtpUser = 'mailpit-tester';
  const smtpPass = 'mp_test_secret_987654';
  const sftpUser = 'sftpgo-tester';
  const sftpPass = 'sg_test_secret_123456';

  async function api<T = unknown>(
    urlPath: string,
    options: { method?: string; token?: string; body?: unknown } = {}
  ): Promise<{ status: number; body: { success: boolean; data: T; error: { code: string; message: string } | null } }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const body = (await res.json()) as { success: boolean; data: T; error: { code: string; message: string } | null };
    return { status: res.status, body };
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-conn-sandbox-'));
    exportDir = path.join(tmpDir, 'exports');
    sftpRoot = path.join(tmpDir, 'sftp-root');
    fs.mkdirSync(exportDir, { recursive: true });
    fs.mkdirSync(path.join(sftpRoot, 'incoming'), { recursive: true });
    fs.writeFileSync(path.join(exportDir, 'fatture-2026.csv'), 'id,importo\n101,1250.00\n', 'utf8');

    smtpHandle = await startTestSmtpServer(smtpUser, smtpPass);
    sftpHandle = await startTestSftpServer(sftpUser, sftpPass, sftpRoot);

    platform = createPlatform({
      dbPath: path.join(tmpDir, 'sandbox.db'),
      masterKey: crypto.randomBytes(32).toString('hex'),
      startScheduler: false,
    });

    await new Promise<void>((resolve) => {
      apiServer = platform.app.listen(0, '127.0.0.1', () => {
        const addr = apiServer.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });

    const login = await api<{ sessionToken: string }>('/api/v1/auth/demo-login', {
      method: 'POST',
      body: { role: 'platform_admin' },
    });
    assert.equal(login.status, 200);
    adminToken = login.body.data.sessionToken;

    // Register allowlisted export mount & Vault secrets for both SMTP and SFTP
    const mountRes = await api<{ id: string }>('/api/v1/security/mounts', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Sandbox Exports',
        hostPath: exportDir,
        containerPath: '/mnt/sandbox',
        accessMode: 'rw',
      },
    });
    assert.equal(mountRes.status, 201);

    const secrets: Array<[string, string]> = [
      ['SMTP_HOST', '127.0.0.1'],
      ['SMTP_PORT', String(smtpHandle.port)],
      ['SMTP_USER', smtpUser],
      ['SMTP_PASS', smtpPass],
      ['SMTP_FROM', 'cronforge@azienda.example'],
      ['SFTP_HOST', '127.0.0.1'],
      ['SFTP_PORT', String(sftpHandle.port)],
      ['SFTP_USER', sftpUser],
      ['SFTP_PASSWORD', sftpPass],
    ];
    for (const [keyName, value] of secrets) {
      const s = await api('/api/v1/secrets', {
        method: 'POST',
        token: adminToken,
        body: { keyName, value, scope: 'global', description: `Sandbox ${keyName}` },
      });
      assert.equal(s.status, 201);
    }
  });

  after(async () => {
    await new Promise<void>((r) => apiServer.close(() => r()));
    await new Promise<void>((r) => smtpHandle.server.close(() => r()));
    await new Promise<void>((r) => sftpHandle.server.close(() => r()));
    platform.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. native_email verifies SMTP AUTH connection, zips allowlisted folder, and delivers MIME email', async () => {
    const emailConfig = JSON.stringify({
      operation: 'send_email',
      to: 'amministrazione@azienda.example',
      subject: 'Report Sandbox Settimanale',
      bodyText: 'Report automatico con allegato compresso.',
      attachMode: 'zip_folder',
      attachmentPath: exportDir,
      attachmentName: 'report_sandbox.zip',
      hostEnvKey: 'SMTP_HOST',
      portEnvKey: 'SMTP_PORT',
      userEnvKey: 'SMTP_USER',
      passEnvKey: 'SMTP_PASS',
      fromEnvKey: 'SMTP_FROM',
    });

    // Interactive connection test
    const testRes = await api<{ ok: boolean; summary: string }>('/api/v1/connectors/test', {
      method: 'POST',
      token: adminToken,
      body: {
        runtime: 'native_email',
        scriptBody: emailConfig,
        secretKeys: ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'],
      },
    });
    assert.equal(testRes.status, 200);
    assert.equal(testRes.body.data.ok, true, testRes.body.data.summary);

    // Create & execute real native_email job
    const mounts = await api<Array<{ id: string; hostPath: string }>>('/api/v1/security/mounts', { token: adminToken });
    const sandboxMount = mounts.body.data.find((m) => m.hostPath === exportDir);
    assert.ok(sandboxMount);

    const jobRes = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Sandbox Email Report',
        runtime: 'native_email',
        cronExpression: '0 9 * * 1',
        timezone: 'Europe/Rome',
        secretKeys: ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'],
        allowedMountIds: [sandboxMount.id],
        scriptBody: emailConfig,
      },
    });
    assert.equal(jobRes.status, 201);

    const run = await platform.executor.triggerJob(jobRes.body.data.id, { trigger: 'MANUAL' });
    const done = await platform.executor.waitForRunCompletion(run.id, 10_000);
    assert.equal(done.status, 'SUCCESS', done.errorMessage ?? 'email run failed');

    assert.equal(smtpHandle.messages.length, 1);
    const msg = smtpHandle.messages[0];
    assert.ok(msg.rcptTo.some((r) => r.includes('amministrazione@azienda.example')));
    assert.ok(msg.rawData.includes('Subject: Report Sandbox Settimanale'));
    assert.ok(msg.rawData.includes('report_sandbox.zip'), 'Email must carry zipped folder attachment');
  });

  it('2. native_sftp captures SHA-256 fingerprint, blocks mismatched pin (MITM), and uploads files end-to-end', async () => {
    const baseSftpConfig = {
      operation: 'upload_dir',
      port: sftpHandle.port,
      hostEnvKey: 'SFTP_HOST',
      userEnvKey: 'SFTP_USER',
      passwordEnvKey: 'SFTP_PASSWORD',
      localPath: exportDir,
      remotePath: '/incoming',
      filePattern: '*.csv',
    };

    // 1. Handshake & capture real SHA-256 host key fingerprint
    const testRes = await api<{
      ok: boolean;
      summary: string;
      details: { observedHostKeyFingerprint?: string; remotePathExists?: boolean };
    }>('/api/v1/connectors/test', {
      method: 'POST',
      token: adminToken,
      body: {
        runtime: 'native_sftp',
        scriptBody: JSON.stringify(baseSftpConfig),
        secretKeys: ['SFTP_HOST', 'SFTP_PORT', 'SFTP_USER', 'SFTP_PASSWORD'],
      },
    });
    assert.equal(testRes.status, 200);
    assert.equal(testRes.body.data.ok, true, testRes.body.data.summary);
    const fingerprint = testRes.body.data.details.observedHostKeyFingerprint;
    assert.ok(fingerprint && fingerprint.startsWith('SHA256:'), 'Must capture SHA256 host key fingerprint');
    assert.equal(testRes.body.data.details.remotePathExists, true);

    // 2. Reject mismatched pinned fingerprint (MITM protection)
    const badPinRes = await api<{ ok: boolean }>('/api/v1/connectors/test', {
      method: 'POST',
      token: adminToken,
      body: {
        runtime: 'native_sftp',
        scriptBody: JSON.stringify({
          ...baseSftpConfig,
          hostKeyFingerprint: '0000000000000000000000000000000000000000000000000000000000000000',
        }),
        secretKeys: ['SFTP_HOST', 'SFTP_PORT', 'SFTP_USER', 'SFTP_PASSWORD'],
      },
    });
    assert.equal(badPinRes.status, 200);
    assert.equal(badPinRes.body.data.ok, false, 'Mismatched SSH host key pin must fail handshake');

    // 3. Real SFTP upload_dir job with valid pinned fingerprint
    const mounts = await api<Array<{ id: string; hostPath: string }>>('/api/v1/security/mounts', { token: adminToken });
    const sandboxMount = mounts.body.data.find((m) => m.hostPath === exportDir);
    assert.ok(sandboxMount);

    const jobRes = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Sandbox SFTP Upload',
        runtime: 'native_sftp',
        cronExpression: '0 */2 * * *',
        timezone: 'Europe/Rome',
        secretKeys: ['SFTP_HOST', 'SFTP_PORT', 'SFTP_USER', 'SFTP_PASSWORD'],
        allowedMountIds: [sandboxMount.id],
        scriptBody: JSON.stringify({ ...baseSftpConfig, hostKeyFingerprint: fingerprint }),
      },
    });
    assert.equal(jobRes.status, 201);

    const run = await platform.executor.triggerJob(jobRes.body.data.id, { trigger: 'MANUAL' });
    const done = await platform.executor.waitForRunCompletion(run.id, 10_000);
    assert.equal(done.status, 'SUCCESS', done.errorMessage ?? 'sftp upload failed');

    const uploadedPath = path.join(sftpRoot, 'incoming', 'fatture-2026.csv');
    assert.ok(fs.existsSync(uploadedPath), 'Uploaded CSV must exist on SFTP server root');
    assert.equal(fs.readFileSync(uploadedPath, 'utf8'), 'id,importo\n101,1250.00\n');
  });

  it('3. Security guardrails: SSRF metadata block remains active and Compose dev-tools stay strictly loopback & out of the production stack', async () => {
    // Cloud metadata IP must still be rejected by native_email & native_sftp
    const ssrfEmail = await testConnectorConnection({
      runtime: 'native_email',
      scriptBody: JSON.stringify({
        operation: 'send_email',
        to: 'ops@azienda.example',
        subject: 'SSRF Test',
        bodyText: 'Blocked',
      }),
      env: { SMTP_HOST: '169.254.169.254', SMTP_PORT: '25', SMTP_USER: 'u', SMTP_PASS: 'p' },
      mounts: [],
    });
    assert.equal(ssrfEmail.ok, false);
    assert.match(ssrfEmail.summary, /metadata|blocked/i);

    const ssrfSftp = await testConnectorConnection({
      runtime: 'native_sftp',
      scriptBody: JSON.stringify({
        operation: 'list_remote',
        host: 'metadata.google.internal',
        remotePath: '/',
      }),
      env: { SFTP_USER: 'u', SFTP_PASSWORD: 'p' },
      mounts: [],
    });
    assert.equal(ssrfSftp.ok, false);
    assert.match(ssrfSftp.summary, /metadata|blocked/i);

    // Verify Docker Compose dev-tools security posture
    const highscale = fs.readFileSync(path.resolve('docker-compose.highscale.yml'), 'utf8');
    const devTools = fs.readFileSync(path.resolve('docker-compose.dev-tools.yml'), 'utf8');

    // The production stack must not define the sandbox at all: Compose interpolates every
    // service, including those of inactive profiles, so any DEV_* guard here would block
    // `docker compose -f docker-compose.highscale.yml up` in production (issue #18).
    assert.ok(!/^\s{2}(mailpit|sftpgo):/m.test(highscale), 'Sandbox services must live only in docker-compose.dev-tools.yml');
    assert.ok(!highscale.includes('${DEV_'), 'Production stack must not require DEV_* sandbox variables');

    assert.ok(devTools.includes('127.0.0.1:1025:1025'), 'Mailpit SMTP must bind loopback only');
    assert.ok(devTools.includes('127.0.0.1:8025:8025'), 'Mailpit UI must bind loopback only');
    assert.ok(devTools.includes('127.0.0.1:2022:2022'), 'SFTPGo SFTP must bind loopback only');
    assert.ok(devTools.includes('127.0.0.1:8085:8080'), 'SFTPGo UI must bind loopback only');
    assert.ok(devTools.includes('SFTPGO_FTPD__BINDINGS__0__PORT: "0"'), 'Plaintext FTP must be disabled');
    assert.ok(devTools.includes('${DEV_MAILPIT_PASS:?'), 'Mailpit password must come from env');
    assert.ok(devTools.includes('${DEV_SFTPGO_ADMIN_PASS:?'), 'SFTPGo admin password must come from env');
  });
});
