import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { TarArchive, ZipArchive } from 'archiver';
import nodemailer from 'nodemailer';
import SftpClient from 'ssh2-sftp-client';
import { logger } from './logger.js';
import { assertNoCloudMetadataHostAsync, isCloudMetadataIp } from './security.js';
import type { JobRuntime, RunStatus } from './types.js';

export type NativeConnectorRuntime = 'native_files' | 'native_sftp' | 'native_email';

export const NATIVE_CONNECTOR_RUNTIMES: readonly NativeConnectorRuntime[] = [
  'native_files',
  'native_sftp',
  'native_email',
] as const;

export function isNativeConnectorRuntime(runtime: string): runtime is NativeConnectorRuntime {
  return (NATIVE_CONNECTOR_RUNTIMES as readonly string[]).includes(runtime);
}

export interface ConnectorMount {
  hostPath: string;
  containerPath?: string;
  accessMode: 'ro' | 'rw';
}

export interface NativeFilesConfig {
  operation: 'archive_zip' | 'archive_targz' | 'rename_batch' | 'move_files' | 'copy_files' | 'list_files';
  sourcePath: string;
  destinationPath?: string;
  filePattern?: string;
  renameTemplate?: string; // e.g. "{name}_{date}{ext}"
  archiveName?: string; // e.g. "export_{date}.zip"
  recursive?: boolean;
  computeSha256?: boolean;
}

export interface NativeSftpConfig {
  operation: 'upload_dir' | 'upload_file' | 'download_dir' | 'download_file' | 'list_remote' | 'rename_remote';
  host?: string; // falls back to env.SFTP_HOST
  port?: number; // falls back to env.SFTP_PORT or 22
  username?: string; // falls back to env.SFTP_USER
  hostEnvKey?: string;
  userEnvKey?: string;
  passwordEnvKey?: string;
  privateKeyEnvKey?: string;
  /** Optional SSH host key SHA-256 fingerprint pinning (e.g. "SHA256:..." or 64-char hex) */
  hostKeyFingerprint?: string;
  localPath?: string;
  remotePath: string;
  remoteTargetPath?: string; // used by rename_remote
  filePattern?: string;
}

export interface NativeEmailConfig {
  operation?: 'send_email';
  to: string; // comma-separated recipients
  cc?: string;
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  attachMode?: 'none' | 'single_file' | 'zip_folder';
  attachmentPath?: string;
  attachmentName?: string;
  hostEnvKey?: string;
  portEnvKey?: string;
  userEnvKey?: string;
  passEnvKey?: string;
  fromEnvKey?: string;
  secure?: boolean;
}

export interface NativeExecutionContext {
  runtime: NativeConnectorRuntime;
  scriptBody: string;
  env: Record<string, string>;
  mounts: ConnectorMount[];
  runDir: string;
  dryRun: boolean;
  timeoutSeconds: number;
  signal?: AbortSignal;
  log: (stream: 'stdout' | 'stderr' | 'system', line: string) => void;
  emitXcom?: (key: string, value: unknown) => void;
}

export interface NativeExecutionResult {
  status: RunStatus;
  exitCode: number;
  errorMessage: string | null;
}

export interface ConnectorConnectionTestResult {
  ok: boolean;
  runtime: NativeConnectorRuntime;
  latencyMs: number;
  summary: string;
  details: Record<string, unknown>;
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Connector operation aborted due to timeout or operator cancellation');
  }
}

async function pathExistsAsync(p: string): Promise<boolean> {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

function globToRegExp(pattern?: string): RegExp {
  const clean = (pattern || '*').trim() || '*';
  const escaped = clean
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

function formatDateTokens(now: Date): { date: string; timestamp: string } {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const hh = String(now.getUTCHours()).padStart(2, '0');
  const mi = String(now.getUTCMinutes()).padStart(2, '0');
  const ss = String(now.getUTCSeconds()).padStart(2, '0');
  return {
    date: `${yyyy}${mm}${dd}`,
    timestamp: `${yyyy}${mm}${dd}-${hh}${mi}${ss}`,
  };
}

function applyTemplate(template: string, vars: Record<string, string>): string {
  let out = template;
  for (const [k, v] of Object.entries(vars)) {
    out = out.split(`{${k}}`).join(v);
  }
  return out;
}

function assertSafeFilename(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..') || trimmed.includes('\0')) {
    throw new Error(`Unsafe generated filename rejected: "${name}"`);
  }
  return trimmed;
}

function assertSafeRemoteHost(rawHost: string): string {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!host || /\s/.test(host) || host.includes('/') || host.includes('\0')) {
    throw new Error('Invalid remote host name');
  }
  if (
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === 'metadata' ||
    host === 'instance-data' ||
    isCloudMetadataIp(host)
  ) {
    throw new Error(`Blocked cloud metadata endpoint: ${host}`);
  }
  return rawHost.trim();
}

async function assertSafeRemoteHostAsync(rawHost: string): Promise<string> {
  const safe = assertSafeRemoteHost(rawHost);
  await assertNoCloudMetadataHostAsync(safe);
  return safe;
}

function assertNoHeaderInjection(label: string, value: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`Invalid control characters detected in email ${label}`);
  }
  return value.trim();
}

/**
 * Normalizes a pinned SSH host key fingerprint into lowercase hex (SHA-256)
 * or canonical OpenSSH `SHA256:<base64>` string for constant-time verification.
 */
export function normalizeSshFingerprint(raw: string): { format: 'hex' | 'sha256-b64'; value: string } {
  const trimmed = raw.trim();
  if (/^SHA256:[A-Za-z0-9+/=]{43,44}$/.test(trimmed)) {
    return { format: 'sha256-b64', value: trimmed.replace(/=+$/, '') };
  }
  const cleanHex = trimmed.replace(/^sha256:/i, '').replace(/:/g, '').toLowerCase();
  if (/^[0-9a-f]{64}$/.test(cleanHex)) {
    return { format: 'hex', value: cleanHex };
  }
  throw new Error('Invalid SSH hostKeyFingerprint format. Use "SHA256:<base64>" or a 64-character SHA-256 hex digest.');
}

function formatHostHashAsOpenSsh(hexDigest: string): string {
  const buf = Buffer.from(hexDigest, 'hex');
  return `SHA256:${buf.toString('base64').replace(/=+$/, '')}`;
}

function verifySshHostHash(presentedHex: string, expectedRaw: string): boolean {
  const expected = normalizeSshFingerprint(expectedRaw);
  const presentedClean = presentedHex.toLowerCase();
  const actualValue = expected.format === 'hex' ? presentedClean : formatHostHashAsOpenSsh(presentedClean);
  const a = Buffer.from(actualValue, 'utf8');
  const b = Buffer.from(expected.value, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function resolveConfinedLocalPath(
  requestedPath: string,
  mounts: ConnectorMount[],
  requireWrite: boolean
): { resolved: string; mount: ConnectorMount } {
  const trimmed = requestedPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('Local path cannot be empty');
  }
  if (mounts.length === 0) {
    throw new Error('No allowlisted host paths assigned to this job. Assign an approved mount in Security -> Sandbox & Paths.');
  }

  let candidate = trimmed;
  for (const m of mounts) {
    if (m.containerPath && (trimmed === m.containerPath || trimmed.startsWith(m.containerPath + '/'))) {
      const rel = trimmed.slice(m.containerPath.length).replace(/^\/+/, '');
      candidate = path.resolve(m.hostPath, rel);
      break;
    }
  }

  const resolved = path.resolve(candidate);
  for (const m of mounts) {
    const base = path.resolve(m.hostPath);
    const inside = resolved === base || resolved.startsWith(base + path.sep);
    if (!inside) continue;

    if (fs.existsSync(base)) {
      const realBase = fs.realpathSync(base);
      let probe = resolved;
      while (!fs.existsSync(probe)) {
        const parent = path.dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
      if (fs.existsSync(probe)) {
        const realTarget = fs.realpathSync(probe);
        if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
          throw new Error(`Symlink escape blocked outside allowlisted directory ${base}`);
        }
      }
    }

    if (requireWrite && m.accessMode !== 'rw') {
      throw new Error(`Allowlisted mount "${base}" is read-only (ro); write access (rw) is required for this operation.`);
    }
    return { resolved, mount: m };
  }

  throw new Error(
    `Path "${trimmed}" is outside the job's allowlisted directories. Allowed roots: ${mounts.map((m) => m.hostPath).join(', ')}`
  );
}

export async function resolveConfinedLocalPathAsync(
  requestedPath: string,
  mounts: ConnectorMount[],
  requireWrite: boolean
): Promise<{ resolved: string; mount: ConnectorMount }> {
  const trimmed = requestedPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('Local path cannot be empty');
  }
  if (mounts.length === 0) {
    throw new Error('No allowlisted host paths assigned to this job. Assign an approved mount in Security -> Sandbox & Paths.');
  }

  let candidate = trimmed;
  for (const m of mounts) {
    if (m.containerPath && (trimmed === m.containerPath || trimmed.startsWith(m.containerPath + '/'))) {
      const rel = trimmed.slice(m.containerPath.length).replace(/^\/+/, '');
      candidate = path.resolve(m.hostPath, rel);
      break;
    }
  }

  const resolved = path.resolve(candidate);
  for (const m of mounts) {
    const base = path.resolve(m.hostPath);
    const inside = resolved === base || resolved.startsWith(base + path.sep);
    if (!inside) continue;

    if (await pathExistsAsync(base)) {
      const realBase = await fsp.realpath(base);
      let probe = resolved;
      while (!(await pathExistsAsync(probe))) {
        const parent = path.dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
      if (await pathExistsAsync(probe)) {
        const realTarget = await fsp.realpath(probe);
        if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
          throw new Error(`Symlink escape blocked outside allowlisted directory ${base}`);
        }
      }
    }

    if (requireWrite && m.accessMode !== 'rw') {
      throw new Error(`Allowlisted mount "${base}" is read-only (ro); write access (rw) is required for this operation.`);
    }
    return { resolved, mount: m };
  }

  throw new Error(
    `Path "${trimmed}" is outside the job's allowlisted directories. Allowed roots: ${mounts.map((m) => m.hostPath).join(', ')}`
  );
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function moveFileCrossDeviceSafe(src: string, dst: string): Promise<void> {
  try {
    await fsp.rename(src, dst);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EXDEV') {
      await fsp.copyFile(src, dst);
      await fsp.unlink(src);
      return;
    }
    throw err;
  }
}

async function collectFilesAsync(
  dir: string,
  relBase: string,
  matcher: RegExp,
  recursive: boolean,
  excludePath: string | null,
  signal?: AbortSignal
): Promise<Array<{ fullPath: string; relPath: string }>> {
  checkAborted(signal);
  const results: Array<{ fullPath: string; relPath: string }> = [];
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  let counter = 0;

  for (const entry of entries) {
    counter += 1;
    if (counter % 50 === 0) {
      checkAborted(signal);
      await yieldEventLoop();
    }
    const full = path.join(dir, entry.name);
    const rel = relBase ? path.posix.join(relBase, entry.name) : entry.name;
    if (full === excludePath || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (recursive) {
        const sub = await collectFilesAsync(full, rel, matcher, true, excludePath, signal);
        results.push(...sub);
      }
    } else if (entry.isFile() && matcher.test(entry.name)) {
      results.push({ fullPath: full, relPath: rel });
    }
  }
  return results;
}

async function createArchiveAsync(
  format: 'zip' | 'tar',
  sourceDir: string,
  outputPath: string,
  matcher: RegExp,
  recursive: boolean,
  signal?: AbortSignal
): Promise<{ filesCount: number; bytes: number }> {
  const files = await collectFilesAsync(sourceDir, '', matcher, recursive, outputPath, signal);

  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputPath);
    const archive = format === 'zip' ? new ZipArchive({ zlib: { level: 6 } }) : new TarArchive({ gzip: true });

    const onAbort = () => {
      archive.abort();
      output.destroy(new Error('Archive creation aborted'));
      reject(new Error('Archive creation aborted due to timeout or cancellation'));
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    output.on('close', () => {
      cleanup();
      resolve({ filesCount: files.length, bytes: archive.pointer() });
    });
    output.on('error', (err) => {
      cleanup();
      reject(err);
    });
    archive.on('error', (err) => {
      cleanup();
      reject(err);
    });
    archive.pipe(output);

    try {
      for (const f of files) {
        archive.file(f.fullPath, { name: f.relPath });
      }
      void archive.finalize();
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}

export function validateNativeConnectorConfig(
  runtime: JobRuntime,
  scriptBody: string
): { valid: boolean; error?: string; parsed?: Record<string, unknown> } {
  if (!isNativeConnectorRuntime(runtime)) return { valid: true };
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(scriptBody);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { valid: false, error: 'Native connector configuration must be a JSON object' };
    }
    parsed = raw as Record<string, unknown>;
  } catch {
    return { valid: false, error: 'Native connector configuration must be valid JSON' };
  }

  if (runtime === 'native_files') {
    const op = String(parsed.operation ?? '');
    const validOps = ['archive_zip', 'archive_targz', 'rename_batch', 'move_files', 'copy_files', 'list_files'];
    if (!validOps.includes(op)) {
      return { valid: false, error: `native_files operation must be one of: ${validOps.join(', ')}` };
    }
    if (!String(parsed.sourcePath ?? '').trim()) {
      return { valid: false, error: 'native_files requires sourcePath' };
    }
    if (['move_files', 'copy_files'].includes(op) && !String(parsed.destinationPath ?? '').trim()) {
      return { valid: false, error: `native_files "${op}" requires destinationPath` };
    }
  } else if (runtime === 'native_sftp') {
    const op = String(parsed.operation ?? '');
    const validOps = ['upload_dir', 'upload_file', 'download_dir', 'download_file', 'list_remote', 'rename_remote'];
    if (!validOps.includes(op)) {
      return { valid: false, error: `native_sftp operation must be one of: ${validOps.join(', ')}` };
    }
    if (!String(parsed.remotePath ?? '').trim()) {
      return { valid: false, error: 'native_sftp requires remotePath' };
    }
    if (parsed.host) {
      try {
        assertSafeRemoteHost(String(parsed.host));
      } catch (err) {
        return { valid: false, error: err instanceof Error ? err.message : 'Invalid SFTP host' };
      }
    }
    if (parsed.hostKeyFingerprint && String(parsed.hostKeyFingerprint).trim()) {
      try {
        normalizeSshFingerprint(String(parsed.hostKeyFingerprint));
      } catch (err) {
        return { valid: false, error: err instanceof Error ? err.message : 'Invalid SFTP hostKeyFingerprint' };
      }
    }
  } else if (runtime === 'native_email') {
    const to = String(parsed.to ?? '').trim();
    const subject = String(parsed.subject ?? '').trim();
    if (!to || !to.includes('@')) {
      return { valid: false, error: 'native_email requires at least one valid recipient in "to"' };
    }
    if (!subject) {
      return { valid: false, error: 'native_email requires a non-empty subject' };
    }
    try {
      assertNoHeaderInjection('to', to);
      assertNoHeaderInjection('subject', subject);
      if (parsed.cc) assertNoHeaderInjection('cc', String(parsed.cc));
    } catch (err) {
      return { valid: false, error: err instanceof Error ? err.message : 'Invalid email headers' };
    }
  }

  return { valid: true, parsed };
}

export async function executeNativeConnector(ctx: NativeExecutionContext): Promise<NativeExecutionResult> {
  const validation = validateNativeConnectorConfig(ctx.runtime, ctx.scriptBody);
  if (!validation.valid || !validation.parsed) {
    ctx.log('stderr', `[Native Connector Validation Error] ${validation.error ?? 'Invalid JSON config'}`);
    return { status: 'FAILED', exitCode: 2, errorMessage: validation.error ?? 'Invalid connector config' };
  }

  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  if (ctx.signal) {
    if (ctx.signal.aborted) controller.abort();
    else ctx.signal.addEventListener('abort', forwardAbort, { once: true });
  }
  const timeoutTimer = setTimeout(() => controller.abort(), Math.max(1, ctx.timeoutSeconds) * 1000);
  timeoutTimer.unref();

  const scopedCtx: NativeExecutionContext = { ...ctx, signal: controller.signal };

  try {
    if (scopedCtx.runtime === 'native_files') {
      return await runNativeFiles(validation.parsed as unknown as NativeFilesConfig, scopedCtx);
    }
    if (scopedCtx.runtime === 'native_sftp') {
      return await runNativeSftp(validation.parsed as unknown as NativeSftpConfig, scopedCtx);
    }
    return await runNativeEmail(validation.parsed as unknown as NativeEmailConfig, scopedCtx);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const timedOut = controller.signal.aborted && !ctx.signal?.aborted;
    ctx.log('stderr', `[Native Connector Error] ${message}`);
    return {
      status: timedOut ? 'TIMEOUT' : 'FAILED',
      exitCode: timedOut ? 124 : 1,
      errorMessage: message,
    };
  } finally {
    clearTimeout(timeoutTimer);
    if (ctx.signal) ctx.signal.removeEventListener('abort', forwardAbort);
  }
}

async function runNativeFiles(cfg: NativeFilesConfig, ctx: NativeExecutionContext): Promise<NativeExecutionResult> {
  checkAborted(ctx.signal);
  const needsSourceWrite = cfg.operation === 'rename_batch' || cfg.operation === 'move_files';
  const { resolved: sourceDir } = await resolveConfinedLocalPathAsync(cfg.sourcePath, ctx.mounts, needsSourceWrite);
  const matcher = globToRegExp(cfg.filePattern);
  const tokens = formatDateTokens(new Date());

  ctx.log(
    'system',
    `[native_files] Async non-blocking engine | op=${cfg.operation} | source=${sourceDir} | pattern=${cfg.filePattern || '*'}`
  );

  if (!(await pathExistsAsync(sourceDir))) {
    throw new Error(`Source directory does not exist: ${sourceDir}`);
  }

  const allEntries = await fsp.readdir(sourceDir, { withFileTypes: true });
  const entries = allEntries.filter((e) => e.isFile() && !e.isSymbolicLink() && matcher.test(e.name));
  ctx.log('stdout', `Matched ${entries.length} file(s) in ${sourceDir}`);

  if (ctx.dryRun) {
    for (const e of entries.slice(0, 20)) {
      ctx.log('stdout', `  [DRY-RUN] would process: ${e.name}`);
    }
    ctx.log('system', `[native_files] Dry-run verification passed (no files modified).`);
    return { status: 'SUCCESS', exitCode: 0, errorMessage: null };
  }

  if (cfg.operation === 'list_files') {
    for (let i = 0; i < entries.length; i += 1) {
      if (i % 25 === 0) {
        checkAborted(ctx.signal);
        await yieldEventLoop();
      }
      const e = entries[i];
      const full = path.join(sourceDir, e.name);
      const stat = await fsp.stat(full);
      const digest = cfg.computeSha256 ? ` sha256=${(await sha256File(full)).slice(0, 16)}...` : '';
      ctx.log('stdout', `${e.name} (${stat.size} bytes)${digest}`);
    }
    return { status: 'SUCCESS', exitCode: 0, errorMessage: null };
  }

  if (cfg.operation === 'archive_zip' || cfg.operation === 'archive_targz') {
    const destBaseRaw = cfg.destinationPath?.trim() || cfg.sourcePath;
    const { resolved: destDir } = await resolveConfinedLocalPathAsync(destBaseRaw, ctx.mounts, true);
    await fsp.mkdir(destDir, { recursive: true });
    const ext = cfg.operation === 'archive_zip' ? '.zip' : '.tar.gz';
    const rawArchiveName = cfg.archiveName?.trim() || `archive_{timestamp}${ext}`;
    const safeArchiveName = assertSafeFilename(applyTemplate(rawArchiveName, tokens));
    const archivePath = path.join(destDir, safeArchiveName);

    const { filesCount, bytes } = await createArchiveAsync(
      cfg.operation === 'archive_zip' ? 'zip' : 'tar',
      sourceDir,
      archivePath,
      matcher,
      Boolean(cfg.recursive),
      ctx.signal
    );
    const digest = await sha256File(archivePath);
    ctx.log('stdout', `Archive created: ${archivePath} (${filesCount} files, ${bytes} bytes)`);
    ctx.log('stdout', `SHA-256: ${digest}`);
    ctx.emitXcom?.('archive_path', archivePath);
    ctx.emitXcom?.('archive_sha256', digest);
    ctx.emitXcom?.('files_count', filesCount);
    ctx.emitXcom?.('archive_bytes', bytes);
    return { status: 'SUCCESS', exitCode: 0, errorMessage: null };
  }

  if (cfg.operation === 'rename_batch') {
    const template = cfg.renameTemplate?.trim() || '{name}_{date}{ext}';
    let renamed = 0;
    for (let i = 0; i < entries.length; i += 1) {
      if (i % 25 === 0) {
        checkAborted(ctx.signal);
        await yieldEventLoop();
      }
      const e = entries[i];
      const ext = path.extname(e.name);
      const baseName = path.basename(e.name, ext);
      const nextName = assertSafeFilename(
        applyTemplate(template, {
          name: baseName,
          ext,
          date: tokens.date,
          timestamp: tokens.timestamp,
          index: String(i + 1).padStart(3, '0'),
        })
      );
      if (nextName === e.name) continue;
      await fsp.rename(path.join(sourceDir, e.name), path.join(sourceDir, nextName));
      ctx.log('stdout', `Renamed: ${e.name} -> ${nextName}`);
      renamed += 1;
    }
    ctx.log('stdout', `Batch rename complete: ${renamed} file(s) renamed.`);
    return { status: 'SUCCESS', exitCode: 0, errorMessage: null };
  }

  if (cfg.operation === 'move_files' || cfg.operation === 'copy_files') {
    if (!cfg.destinationPath?.trim()) {
      throw new Error('destinationPath is required for move_files/copy_files');
    }
    const { resolved: destDir } = await resolveConfinedLocalPathAsync(cfg.destinationPath, ctx.mounts, true);
    await fsp.mkdir(destDir, { recursive: true });
    let processed = 0;
    for (let i = 0; i < entries.length; i += 1) {
      if (i % 20 === 0) {
        checkAborted(ctx.signal);
        await yieldEventLoop();
      }
      const e = entries[i];
      const src = path.join(sourceDir, e.name);
      const dst = path.join(destDir, e.name);
      if (cfg.operation === 'move_files') {
        await moveFileCrossDeviceSafe(src, dst);
        ctx.log('stdout', `Moved: ${e.name} -> ${destDir}`);
      } else {
        await fsp.copyFile(src, dst);
        ctx.log('stdout', `Copied: ${e.name} -> ${destDir}`);
      }
      processed += 1;
    }
    ctx.log('stdout', `Completed ${cfg.operation}: ${processed} file(s).`);
    ctx.emitXcom?.('files_processed', processed);
    ctx.emitXcom?.('destination_path', destDir);
    return { status: 'SUCCESS', exitCode: 0, errorMessage: null };
  }

  throw new Error(`Unsupported native_files operation: ${cfg.operation}`);
}

async function runNativeSftp(cfg: NativeSftpConfig, ctx: NativeExecutionContext): Promise<NativeExecutionResult> {
  checkAborted(ctx.signal);
  const host = await assertSafeRemoteHostAsync(cfg.host || ctx.env[cfg.hostEnvKey || 'SFTP_HOST'] || '');
  const port = Number(cfg.port || ctx.env.SFTP_PORT || 22);
  const username = (cfg.username || ctx.env[cfg.userEnvKey || 'SFTP_USER'] || '').trim();
  const password = ctx.env[cfg.passwordEnvKey || 'SFTP_PASSWORD'] || undefined;
  const privateKey = ctx.env[cfg.privateKeyEnvKey || 'SFTP_PRIVATE_KEY'] || undefined;
  const pinnedFingerprint = cfg.hostKeyFingerprint?.trim() || ctx.env.SFTP_HOST_FINGERPRINT?.trim() || '';

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid SFTP port: ${port}`);
  }
  if (!username) {
    throw new Error(`Missing SFTP username (configure Vault secret ${cfg.userEnvKey || 'SFTP_USER'} or set username).`);
  }
  if (!password && !privateKey) {
    throw new Error(
      `Missing SFTP authentication secret (configure Vault secret ${cfg.passwordEnvKey || 'SFTP_PASSWORD'} or ${cfg.privateKeyEnvKey || 'SFTP_PRIVATE_KEY'}).`
    );
  }
  if (pinnedFingerprint) {
    normalizeSshFingerprint(pinnedFingerprint);
  }

  let resolvedLocal: string | null = null;
  if (cfg.operation !== 'list_remote' && cfg.operation !== 'rename_remote') {
    if (!cfg.localPath?.trim()) {
      throw new Error(`native_sftp "${cfg.operation}" requires localPath inside an allowlisted directory.`);
    }
    const needsWrite = cfg.operation === 'download_dir' || cfg.operation === 'download_file';
    resolvedLocal = (await resolveConfinedLocalPathAsync(cfg.localPath, ctx.mounts, needsWrite)).resolved;
  }

  ctx.log(
    'system',
    `[native_sftp] Async SSH2 SFTP | op=${cfg.operation} | target=${username}@${host}:${port}${cfg.remotePath} | hostKeyPin=${pinnedFingerprint ? 'ENFORCED' : 'UNPINNED'}`
  );

  if (ctx.dryRun) {
    ctx.log(
      'stdout',
      `[DRY-RUN] SFTP config & Vault credentials verified (auth=${privateKey ? 'SSH key' : 'password'}, local=${resolvedLocal ?? 'n/a'}, hostKeyPin=${pinnedFingerprint ? 'enabled' : 'optional'}).`
    );
    return { status: 'SUCCESS', exitCode: 0, errorMessage: null };
  }

  const sftp = new SftpClient();
  let observedFingerprint = '';
  try {
    await sftp.connect({
      host,
      port,
      username,
      ...(password ? { password } : {}),
      ...(privateKey ? { privateKey } : {}),
      hostHash: 'sha256',
      hostVerifier: (presentedHash: string) => {
        observedFingerprint = formatHostHashAsOpenSsh(presentedHash);
        if (!pinnedFingerprint) return true;
        return verifySshHostHash(presentedHash, pinnedFingerprint);
      },
      readyTimeout: Math.min(ctx.timeoutSeconds * 1000, 15_000),
    } as Parameters<SftpClient['connect']>[0]);

    ctx.log(
      'stdout',
      `Connected cleanly to SFTP server ${host}:${port}${observedFingerprint ? ` (SSH host key ${observedFingerprint})` : ''}`
    );

    const matcher = globToRegExp(cfg.filePattern);

    if (cfg.operation === 'list_remote') {
      const list = await sftp.list(cfg.remotePath);
      const filtered = list.filter((item) => matcher.test(item.name));
      ctx.log('stdout', `Remote listing (${filtered.length} entries in ${cfg.remotePath}):`);
      for (const item of filtered.slice(0, 100)) {
        ctx.log('stdout', `  [${item.type}] ${item.name} (${item.size} bytes)`);
      }
    } else if (cfg.operation === 'upload_file' && resolvedLocal) {
      await sftp.fastPut(resolvedLocal, cfg.remotePath);
      ctx.log('stdout', `Uploaded file ${resolvedLocal} -> ${cfg.remotePath}`);
    } else if (cfg.operation === 'upload_dir' && resolvedLocal) {
      await sftp.mkdir(cfg.remotePath, true);
      const dirEntries = await fsp.readdir(resolvedLocal, { withFileTypes: true });
      const files = dirEntries.filter((e) => e.isFile() && !e.isSymbolicLink() && matcher.test(e.name));
      for (const file of files) {
        checkAborted(ctx.signal);
        const localFile = path.join(resolvedLocal, file.name);
        const remoteFile = path.posix.join(cfg.remotePath, file.name);
        await sftp.fastPut(localFile, remoteFile);
        ctx.log('stdout', `Uploaded: ${file.name} -> ${remoteFile}`);
      }
      ctx.log('stdout', `SFTP upload_dir completed: ${files.length} file(s) transferred.`);
    } else if (cfg.operation === 'download_file' && resolvedLocal) {
      await fsp.mkdir(path.dirname(resolvedLocal), { recursive: true });
      await sftp.fastGet(cfg.remotePath, resolvedLocal);
      ctx.log('stdout', `Downloaded ${cfg.remotePath} -> ${resolvedLocal}`);
    } else if (cfg.operation === 'download_dir' && resolvedLocal) {
      await fsp.mkdir(resolvedLocal, { recursive: true });
      const list = await sftp.list(cfg.remotePath);
      const files = list.filter((item) => item.type === '-' && matcher.test(item.name));
      for (const item of files) {
        checkAborted(ctx.signal);
        const safeName = assertSafeFilename(item.name);
        const remoteFile = path.posix.join(cfg.remotePath, safeName);
        const localFile = path.join(resolvedLocal, safeName);
        await sftp.fastGet(remoteFile, localFile);
        ctx.log('stdout', `Downloaded: ${remoteFile} -> ${localFile}`);
      }
      ctx.log('stdout', `SFTP download_dir completed: ${files.length} file(s) transferred.`);
    } else if (cfg.operation === 'rename_remote') {
      if (!cfg.remoteTargetPath?.trim()) {
        throw new Error('rename_remote requires remoteTargetPath');
      }
      await sftp.rename(cfg.remotePath, cfg.remoteTargetPath.trim());
      ctx.log('stdout', `Renamed remote: ${cfg.remotePath} -> ${cfg.remoteTargetPath.trim()}`);
    }

    ctx.emitXcom?.('sftp_remote_path', cfg.remotePath);
    ctx.emitXcom?.('sftp_operation', cfg.operation);
    if (observedFingerprint) ctx.emitXcom?.('sftp_host_fingerprint', observedFingerprint);
    return { status: 'SUCCESS', exitCode: 0, errorMessage: null };
  } finally {
    await sftp.end().catch((err) => {
      logger.debug({ err }, 'Best-effort SFTP disconnect after native_sftp run failed');
    });
  }
}

async function runNativeEmail(cfg: NativeEmailConfig, ctx: NativeExecutionContext): Promise<NativeExecutionResult> {
  checkAborted(ctx.signal);
  const smtpHost = await assertSafeRemoteHostAsync(ctx.env[cfg.hostEnvKey || 'SMTP_HOST'] || '');
  const smtpPort = Number(ctx.env[cfg.portEnvKey || 'SMTP_PORT'] || 587);
  const smtpUser = (ctx.env[cfg.userEnvKey || 'SMTP_USER'] || '').trim();
  const smtpPass = ctx.env[cfg.passEnvKey || 'SMTP_PASS'] || '';
  const smtpFrom = assertNoHeaderInjection('from', ctx.env[cfg.fromEnvKey || 'SMTP_FROM'] || smtpUser);
  const to = assertNoHeaderInjection('to', cfg.to);
  const cc = cfg.cc ? assertNoHeaderInjection('cc', cfg.cc) : undefined;
  const subject = assertNoHeaderInjection('subject', cfg.subject);

  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
    throw new Error(`Invalid SMTP port: ${smtpPort}`);
  }
  if (!smtpUser || !smtpPass) {
    throw new Error(
      `Missing SMTP credentials in Vault (${cfg.userEnvKey || 'SMTP_USER'} and ${cfg.passEnvKey || 'SMTP_PASS'}).`
    );
  }

  const attachMode = cfg.attachMode || 'none';
  let resolvedAttachment: string | null = null;
  if (attachMode !== 'none') {
    if (!cfg.attachmentPath?.trim()) {
      throw new Error(`attachmentPath is required when attachMode="${attachMode}"`);
    }
    resolvedAttachment = (await resolveConfinedLocalPathAsync(cfg.attachmentPath, ctx.mounts, false)).resolved;
    if (!(await pathExistsAsync(resolvedAttachment))) {
      throw new Error(`Attachment path does not exist: ${resolvedAttachment}`);
    }
  }

  ctx.log(
    'system',
    `[native_email] Async SMTP TLS | server=${smtpHost}:${smtpPort} | to=${to} | attachMode=${attachMode}`
  );

  if (ctx.dryRun) {
    ctx.log(
      'stdout',
      `[DRY-RUN] SMTP config, Vault credentials, and attachment policy verified (subject="${subject}", attachment=${resolvedAttachment ?? 'none'}).`
    );
    return { status: 'SUCCESS', exitCode: 0, errorMessage: null };
  }

  let tempZipPath: string | null = null;
  try {
    const attachments: Array<{ filename: string; path: string }> = [];
    if (attachMode === 'single_file' && resolvedAttachment) {
      const digest = await sha256File(resolvedAttachment);
      const filename = assertSafeFilename(cfg.attachmentName?.trim() || path.basename(resolvedAttachment));
      attachments.push({ filename, path: resolvedAttachment });
      ctx.log('stdout', `Prepared file attachment: ${filename} (SHA-256: ${digest.slice(0, 16)}...)`);
    } else if (attachMode === 'zip_folder' && resolvedAttachment) {
      const tokens = formatDateTokens(new Date());
      const zipName = assertSafeFilename(applyTemplate(cfg.attachmentName?.trim() || `bundle_{date}.zip`, tokens));
      tempZipPath = path.join(ctx.runDir, zipName);
      const { filesCount, bytes } = await createArchiveAsync(
        'zip',
        resolvedAttachment,
        tempZipPath,
        globToRegExp('*'),
        true,
        ctx.signal
      );
      const digest = await sha256File(tempZipPath);
      attachments.push({ filename: zipName, path: tempZipPath });
      ctx.log('stdout', `Compressed folder into ${zipName} (${filesCount} files, ${bytes} bytes, SHA-256: ${digest.slice(0, 16)}...)`);
    }

    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: cfg.secure ?? smtpPort === 465,
      auth: { user: smtpUser, pass: smtpPass },
      connectionTimeout: Math.min(ctx.timeoutSeconds * 1000, 15_000),
      greetingTimeout: 10_000,
    });

    const info = await transporter.sendMail({
      from: smtpFrom,
      to,
      ...(cc ? { cc } : {}),
      subject,
      text: cfg.bodyText || '',
      ...(cfg.bodyHtml ? { html: cfg.bodyHtml } : {}),
      attachments,
    });

    ctx.log('stdout', `Email sent cleanly via SMTP (messageId=${info.messageId})`);
    ctx.emitXcom?.('email_message_id', String(info.messageId ?? ''));
    ctx.emitXcom?.('email_recipients', to);
    return { status: 'SUCCESS', exitCode: 0, errorMessage: null };
  } finally {
    if (tempZipPath) {
      await fsp.rm(tempZipPath, { force: true }).catch((err) => {
        logger.debug({ err, tempZipPath }, 'Best-effort cleanup of temporary email archive failed');
      });
    }
  }
}

/**
 * Interactive non-blocking connection tester for NAS / local mounts, SFTP (capturing SSH host key fingerprint),
 * and SMTP credentials before saving or scheduling a job.
 */
export async function testConnectorConnection(params: {
  runtime: NativeConnectorRuntime;
  scriptBody: string;
  env: Record<string, string>;
  mounts: ConnectorMount[];
}): Promise<ConnectorConnectionTestResult> {
  const started = Date.now();
  const validation = validateNativeConnectorConfig(params.runtime, params.scriptBody);
  if (!validation.valid || !validation.parsed) {
    return {
      ok: false,
      runtime: params.runtime,
      latencyMs: Math.max(1, Date.now() - started),
      summary: validation.error ?? 'Invalid connector JSON configuration',
      details: { stage: 'validation' },
    };
  }

  try {
    if (params.runtime === 'native_files') {
      const cfg = validation.parsed as unknown as NativeFilesConfig;
      const needsWrite = ['rename_batch', 'move_files'].includes(cfg.operation);
      const { resolved: sourceDir, mount } = await resolveConfinedLocalPathAsync(
        cfg.sourcePath,
        params.mounts,
        needsWrite
      );
      const exists = await pathExistsAsync(sourceDir);
      if (!exists) {
        return {
          ok: false,
          runtime: 'native_files',
          latencyMs: Math.max(1, Date.now() - started),
          summary: `Path does not exist on host/NAS: ${sourceDir}`,
          details: { resolvedPath: sourceDir, accessMode: mount.accessMode },
        };
      }
      const stat = await fsp.stat(sourceDir);
      if (!stat.isDirectory()) {
        return {
          ok: false,
          runtime: 'native_files',
          latencyMs: Math.max(1, Date.now() - started),
          summary: `Target path is not a directory: ${sourceDir}`,
          details: { resolvedPath: sourceDir },
        };
      }
      await fsp.access(sourceDir, needsWrite ? fs.constants.R_OK | fs.constants.W_OK : fs.constants.R_OK);
      const matcher = globToRegExp(cfg.filePattern);
      const entries = await fsp.readdir(sourceDir, { withFileTypes: true });
      const matchingFiles = entries.filter((e) => e.isFile() && !e.isSymbolicLink() && matcher.test(e.name));

      let destinationVerified: string | null = null;
      if (cfg.destinationPath?.trim()) {
        const dst = await resolveConfinedLocalPathAsync(cfg.destinationPath, params.mounts, true);
        destinationVerified = dst.resolved;
      }

      return {
        ok: true,
        runtime: 'native_files',
        latencyMs: Math.max(1, Date.now() - started),
        summary: `NAS/Directory reachable (${matchingFiles.length} matching file(s), access=${mount.accessMode})`,
        details: {
          resolvedSourcePath: sourceDir,
          resolvedDestinationPath: destinationVerified,
          accessMode: mount.accessMode,
          totalEntries: entries.length,
          matchingFilesCount: matchingFiles.length,
          sampleFiles: matchingFiles.slice(0, 5).map((e) => e.name),
        },
      };
    }

    if (params.runtime === 'native_sftp') {
      const cfg = validation.parsed as unknown as NativeSftpConfig;
      const host = await assertSafeRemoteHostAsync(cfg.host || params.env[cfg.hostEnvKey || 'SFTP_HOST'] || '');
      const port = Number(cfg.port || params.env.SFTP_PORT || 22);
      const username = (cfg.username || params.env[cfg.userEnvKey || 'SFTP_USER'] || '').trim();
      const password = params.env[cfg.passwordEnvKey || 'SFTP_PASSWORD'] || undefined;
      const privateKey = params.env[cfg.privateKeyEnvKey || 'SFTP_PRIVATE_KEY'] || undefined;
      const pinnedFingerprint = cfg.hostKeyFingerprint?.trim() || params.env.SFTP_HOST_FINGERPRINT?.trim() || '';

      if (!username || (!password && !privateKey)) {
        return {
          ok: false,
          runtime: 'native_sftp',
          latencyMs: Math.max(1, Date.now() - started),
          summary: 'Missing SFTP username or password/private key in Vault secrets',
          details: { host, port, usernameProvided: Boolean(username) },
        };
      }

      let observedFingerprint = '';
      let fingerprintMatched = true;
      const sftp = new SftpClient();
      try {
        await sftp.connect({
          host,
          port,
          username,
          ...(password ? { password } : {}),
          ...(privateKey ? { privateKey } : {}),
          hostHash: 'sha256',
          hostVerifier: (presentedHash: string) => {
            observedFingerprint = formatHostHashAsOpenSsh(presentedHash);
            if (!pinnedFingerprint) return true;
            fingerprintMatched = verifySshHostHash(presentedHash, pinnedFingerprint);
            return fingerprintMatched;
          },
          readyTimeout: 8_000,
        } as Parameters<SftpClient['connect']>[0]);

        const exists = await sftp.exists(cfg.remotePath);
        return {
          ok: true,
          runtime: 'native_sftp',
          latencyMs: Math.max(1, Date.now() - started),
          summary: `SFTP handshake succeeded (${username}@${host}:${port})`,
          details: {
            host,
            port,
            remotePath: cfg.remotePath,
            remotePathExists: Boolean(exists),
            observedHostKeyFingerprint: observedFingerprint,
            fingerprintPinned: Boolean(pinnedFingerprint),
            fingerprintMatched,
          },
        };
      } finally {
        await sftp.end().catch((err) => {
          logger.debug({ err }, 'Best-effort SFTP disconnect after connector probe failed');
        });
      }
    }

    // native_email
    const cfg = validation.parsed as unknown as NativeEmailConfig;
    const smtpHost = await assertSafeRemoteHostAsync(params.env[cfg.hostEnvKey || 'SMTP_HOST'] || '');
    const smtpPort = Number(params.env[cfg.portEnvKey || 'SMTP_PORT'] || 587);
    const smtpUser = (params.env[cfg.userEnvKey || 'SMTP_USER'] || '').trim();
    const smtpPass = params.env[cfg.passEnvKey || 'SMTP_PASS'] || '';

    if (!smtpHost || !smtpUser || !smtpPass) {
      return {
        ok: false,
        runtime: 'native_email',
        latencyMs: Math.max(1, Date.now() - started),
        summary: 'Missing SMTP_HOST, SMTP_USER or SMTP_PASS in Vault secrets',
        details: { smtpHost: smtpHost || null, smtpPort },
      };
    }

    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: cfg.secure ?? smtpPort === 465,
      auth: { user: smtpUser, pass: smtpPass },
      connectionTimeout: 8_000,
      greetingTimeout: 6_000,
    });
    await transporter.verify();
    return {
      ok: true,
      runtime: 'native_email',
      latencyMs: Math.max(1, Date.now() - started),
      summary: `SMTP server verified (${smtpHost}:${smtpPort})`,
      details: { smtpHost, smtpPort, secure: cfg.secure ?? smtpPort === 465 },
    };
  } catch (err) {
    return {
      ok: false,
      runtime: params.runtime,
      latencyMs: Math.max(1, Date.now() - started),
      summary: err instanceof Error ? err.message : 'Connector test failed',
      details: { error: err instanceof Error ? err.message : String(err) },
    };
  }
}
