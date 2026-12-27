import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { loadServerConfig } from '../server/config.js';
import { AppError, NotFoundError, ValidationError, toAppError } from '../server/errors.js';
import { createPlatform } from '../server/platform.js';
import { resolveCatalogMessage } from '../shared/errorCatalog.js';

test('Unknown /api/* routes return JSON 404 envelope without X-Powered-By header', async () => {
  const platform = await createPlatform({
    memory: true,
    masterKey: crypto.randomBytes(32).toString('hex'),
    startScheduler: false,
  });
  const server = platform.app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const res = await fetch(`${baseUrl}/api/v1/does-not-exist`);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.ok(res.headers.get('content-type')?.includes('application/json'));
    const json = (await res.json()) as {
      api_version: string;
      success: boolean;
      data: null;
      error: { code: string; message: string };
    };
    assert.equal(json.api_version, 'v1');
    assert.equal(json.success, false);
    assert.equal(json.data, null);
    assert.equal(json.error.code, 'ROUTE_NOT_FOUND');

    // Malformed JSON payload returns 400 VALIDATION_ERROR JSON envelope
    const badJson = await fetch(`${baseUrl}/api/v1/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"broken": ',
    });
    assert.equal(badJson.status, 400);
    const badBody = (await badJson.json()) as { success: boolean; error: { code: string } };
    assert.equal(badBody.success, false);
    assert.equal(badBody.error.code, 'VALIDATION_ERROR');
  } finally {
    server.close();
    await platform.close();
  }
});

test('Centralized Zod config validates defaults and rejects invalid values', () => {
  const cfg = loadServerConfig({ PORT: '3000', NODE_ENV: 'development' });
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.role, 'all');
  assert.equal(cfg.migrateOnStart, true);

  const apiCfg = loadServerConfig({ CRONFORGE_ROLE: 'api', DATABASE_URL: 'postgres://localhost:5432/cf' });
  assert.equal(apiCfg.role, 'api');
  assert.equal(apiCfg.migrateOnStart, false);

  assert.throws(() => loadServerConfig({ PORT: '999999' }), /Invalid CronForge configuration/);
});

test('AppError hierarchy and bilingual error catalog resolve consistently', () => {
  const err = new ValidationError('Bad field', { field: 'cronExpression' });
  assert.equal(err.status, 400);
  assert.equal(err.code, 'VALIDATION_ERROR');
  assert.equal(err.expose, true);

  const notFound = new NotFoundError();
  assert.equal(notFound.status, 404);

  const wrapped = toAppError(Object.assign(new Error('overlap'), { code: 'CONCURRENCY_CONFLICT' }));
  assert.ok(wrapped instanceof AppError);
  assert.equal(wrapped.status, 409);
  assert.equal(wrapped.code, 'CONCURRENCY_CONFLICT');

  assert.ok(resolveCatalogMessage('ROUTE_NOT_FOUND', 'en').includes('not found'));
  assert.ok(resolveCatalogMessage('ROUTE_NOT_FOUND', 'it').includes('non trovato'));
});
