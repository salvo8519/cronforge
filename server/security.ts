import type { NextFunction, Request, Response } from 'express';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { RateLimitTier } from './types.js';

export const TIER_RATE_LIMITS: Record<RateLimitTier, { windowMs: number; maxRequests: number }> = {
  standard: { windowMs: 60_000, maxRequests: 120 },
  elevated: { windowMs: 60_000, maxRequests: 600 },
  enterprise: { windowMs: 60_000, maxRequests: 2400 },
};

export class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();

  check(key: string, maxRequests: number, windowMs: number): { allowed: boolean; remaining: number; resetAt: number } {
    const now = Date.now();
    const cutoff = now - windowMs;
    if (this.buckets.size > 2000) {
      for (const [bucketKey, tsList] of this.buckets.entries()) {
        if (tsList.length === 0 || tsList[tsList.length - 1] <= cutoff) {
          this.buckets.delete(bucketKey);
        }
      }
    }
    const timestamps = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (timestamps.length >= maxRequests) {
      const oldest = timestamps[0] ?? now;
      this.buckets.set(key, timestamps);
      return {
        allowed: false,
        remaining: 0,
        resetAt: oldest + windowMs,
      };
    }
    timestamps.push(now);
    this.buckets.set(key, timestamps);
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - timestamps.length),
      resetAt: now + windowMs,
    };
  }
}

export const ipRateLimiter = new SlidingWindowRateLimiter();
export const apiKeyRateLimiter = new SlidingWindowRateLimiter();

export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: https:",
      "connect-src 'self' https: wss:",
    ].join('; ')
  );
  if (process.env.STRICT_FRAME_OPTIONS === 'true') {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  }
  next();
}

function isPrivateOrBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Alibaba metadata 100.100.100.200
  if (a >= 224) return true;
  return false;
}

function isCloudMetadataIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b, c, d] = parts;
  // AWS/GCP/Azure IMDS link-local range 169.254.0.0/16 and Alibaba IMDS 100.100.100.200
  if (a === 169 && b === 254) return true;
  if (a === 100 && b === 100 && c === 100 && d === 200) return true;
  return false;
}

/**
 * Extracts an embedded IPv4 address from IPv4-mapped IPv6 forms, supporting both
 * dotted-quad (`::ffff:169.254.169.254`) and canonical hex-pair (`::ffff:a9fe:a9fe`,
 * `0:0:0:0:0:ffff:7f00:1`) notations produced by Node's URL parser.
 */
function extractMappedIpv4FromIpv6(rawIp: string): string | null {
  const clean = rawIp.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const mappedMatch = clean.match(/^(?:::|(?:0{1,4}:){5})ffff:(.+)$/);
  if (!mappedMatch) return null;
  const tail = mappedMatch[1];
  if (net.isIPv4(tail)) return tail;
  const hexPair = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hexPair) return null;
  const hi = Number.parseInt(hexPair[1], 16);
  const lo = Number.parseInt(hexPair[2], 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isPrivateOrBlockedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (
    lower === '::1' ||
    lower === '::' ||
    /^0{1,4}(:0{1,4}){6}:0{0,3}[01]$/.test(lower) ||
    /^fe[89ab][0-9a-f]:/.test(lower) || // Link-local fe80::/10
    /^f[cd][0-9a-f]{2}:/.test(lower) || // Unique local fc00::/7 (includes fd00:ec2::254)
    /^ff[0-9a-f]{2}:/.test(lower) || // Multicast ff00::/8
    lower.startsWith('100::') || // Discard-only 100::/64
    /^2001:0?db8:/.test(lower) || // Documentation
    lower.startsWith('64:ff9b:') || // NAT64 well-known/local prefixes
    lower.startsWith('::ffff:0:') // IPv4-translated
  ) {
    return true;
  }
  const mappedV4 = extractMappedIpv4FromIpv6(lower);
  if (mappedV4) {
    return isPrivateOrBlockedIpv4(mappedV4);
  }
  return false;
}

export function isBlockedIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').split('%')[0];
  const version = net.isIP(clean);
  if (version === 4) return isPrivateOrBlockedIpv4(clean);
  if (version === 6) return isPrivateOrBlockedIpv6(clean);
  return true;
}

/**
 * Detects link-local and cloud instance metadata IPs (both IPv4 and IPv6/IPv4-mapped IPv6),
 * suitable for internal-service connectors (Garage S3, SFTP, SMTP) that legitimately allow
 * private LAN/Docker hosts while still strictly blocking cloud metadata endpoints.
 */
export function isCloudMetadataIp(ip: string): boolean {
  const clean = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const version = net.isIP(clean);
  if (version === 4) return isCloudMetadataIpv4(clean);
  if (version === 6) {
    if (clean === 'fd00:ec2::254' || /^fe[89ab][0-9a-f]:/.test(clean)) return true;
    const mappedV4 = extractMappedIpv4FromIpv6(clean);
    if (mappedV4) return isCloudMetadataIpv4(mappedV4);
  }
  return false;
}

const CLOUD_METADATA_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

/**
 * Checks a hostname (and its DNS A/AAAA records when resolvable) to guarantee it does not
 * point to a cloud instance metadata or link-local IP address.
 */
export async function assertNoCloudMetadataHostAsync(rawHost: string): Promise<void> {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!host) {
    throw new Error('Remote host cannot be empty');
  }
  if (CLOUD_METADATA_HOSTNAMES.has(host) || host.endsWith('.metadata.google.internal')) {
    throw new Error(`Blocked cloud metadata host: ${host}`);
  }
  if (net.isIP(host) !== 0) {
    if (isCloudMetadataIp(host)) {
      throw new Error(`Blocked cloud metadata IP address: ${host}`);
    }
    return;
  }
  try {
    const records = await dns.lookup(host, { all: true });
    for (const rec of records) {
      if (isCloudMetadataIp(rec.address)) {
        throw new Error(`Blocked host "${host}" resolving to cloud metadata IP (${rec.address})`);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Blocked ')) {
      throw err;
    }
    // Non-resolvable hosts fail naturally at socket connect time; do not mask DNS lookup errors here.
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

export async function assertSafeOutboundUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked URL protocol: ${parsed.protocol}`);
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error(`Blocked internal hostname: ${hostname}`);
  }

  if (net.isIP(hostname) !== 0) {
    if (isBlockedIpAddress(hostname)) {
      throw new Error(`Blocked private/loopback IP address: ${hostname}`);
    }
    return parsed;
  }

  // Perform DNS lookup and block if any resolved IP is private/loopback/metadata
  try {
    const records = await dns.lookup(hostname, { all: true });
    if (records.length === 0) {
      throw new Error(`Host did not resolve: ${hostname}`);
    }
    for (const rec of records) {
      if (isBlockedIpAddress(rec.address)) {
        throw new Error(`SSRF guard blocked private resolved IP (${rec.address}) for ${hostname}`);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('SSRF guard')) {
      throw err;
    }
    // In hermetic/offline containers DNS might fail for external test hosts; surface cleanly
    throw new Error(`Outbound host resolution failed for ${hostname}`);
  }

  return parsed;
}

const BLOCKED_HOST_MOUNT_ROOTS = [
  '/',
  '/etc',
  '/proc',
  '/sys',
  '/dev',
  '/boot',
  '/root',
  '/run',
  '/var/run',
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib64',
];

const BLOCKED_CONTAINER_MOUNT_TARGETS = [
  '/',
  '/etc',
  '/proc',
  '/sys',
  '/dev',
  '/tmp',
  '/workspace',
  '/usr',
  '/bin',
  '/sbin',
];

function assertPosixHostPathNotBlocked(normalizedPath: string, viaSymlink = false): void {
  const lower = normalizedPath.toLowerCase();
  if (lower.includes('docker.sock') || lower.includes('podman.sock')) {
    throw new Error('Mounting container runtime sockets is strictly forbidden');
  }
  for (const blocked of BLOCKED_HOST_MOUNT_ROOTS) {
    if (blocked === '/') {
      if (normalizedPath === '/') {
        throw new Error(
          viaSymlink
            ? 'Symlink target resolves to forbidden root filesystem "/"'
            : 'Mounting root filesystem "/" is strictly forbidden'
        );
      }
    } else if (normalizedPath === blocked || normalizedPath.startsWith(`${blocked}/`)) {
      throw new Error(
        viaSymlink
          ? `Symlink target resolves into forbidden system directory "${blocked}"`
          : `Mounting critical system directory "${blocked}" is forbidden`
      );
    }
  }
}

export function validateAllowedMountPaths(
  rawHostPath: string,
  rawContainerPath: string
): { hostPath: string; containerPath: string } {
  const hostInput = rawHostPath.trim();
  const containerInput = rawContainerPath.trim();

  if (!hostInput || !containerInput) {
    throw new Error('Both hostPath and containerPath are required');
  }
  if (hostInput.includes('\0') || containerInput.includes('\0')) {
    throw new Error('Mount paths must not contain null bytes');
  }
  if (hostInput.includes('..') || containerInput.includes('..')) {
    throw new Error('Path traversal ("..") is strictly forbidden in mount paths');
  }

  const normalizedHost = hostInput.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
  const lowerHost = normalizedHost.toLowerCase();
  if (lowerHost.includes('docker.sock') || lowerHost.includes('podman.sock')) {
    throw new Error('Mounting container runtime sockets is strictly forbidden');
  }

  // Allow POSIX absolute paths or Windows drive paths (e.g. C:/exports)
  const isPosixAbs = normalizedHost.startsWith('/');
  const isWinAbs = /^[A-Za-z]:\//.test(normalizedHost);
  if (!isPosixAbs && !isWinAbs) {
    throw new Error('hostPath must be an absolute path (e.g. /mnt/exports or C:/exports)');
  }

  if (isPosixAbs) {
    assertPosixHostPathNotBlocked(normalizedHost, false);
    // Resolve existing host path or nearest existing parent to block symlink escapes into /etc, /root, etc.
    if (process.platform !== 'win32') {
      let probe = normalizedHost;
      while (!fs.existsSync(probe)) {
        const parent = path.posix.dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
      if (probe !== '/' && fs.existsSync(probe)) {
        try {
          const realTarget = fs.realpathSync(probe).replace(/\\/g, '/').replace(/\/+$/, '') || '/';
          assertPosixHostPathNotBlocked(realTarget, true);
        } catch (err) {
          if (err instanceof Error && (err.message.includes('forbidden') || err.message.includes('Symlink'))) {
            throw err;
          }
        }
      }
    }
  } else {
    // Windows system roots protection
    if (/^[a-z]:\/(windows|program files|programdata)(\/|$)/i.test(normalizedHost)) {
      throw new Error('Mounting Windows system directories is forbidden');
    }
  }

  const normalizedContainer = containerInput.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
  if (!normalizedContainer.startsWith('/')) {
    throw new Error('containerPath must be an absolute POSIX path inside the container (e.g. /mnt/exports)');
  }
  for (const blocked of BLOCKED_CONTAINER_MOUNT_TARGETS) {
    if (blocked === '/') {
      if (normalizedContainer === '/') {
        throw new Error('containerPath cannot be "/"');
      }
    } else if (normalizedContainer === blocked || normalizedContainer.startsWith(`${blocked}/`)) {
      throw new Error(`containerPath cannot target reserved path "${blocked}"`);
    }
  }
  if (!/^\/[A-Za-z0-9._/-]+$/.test(normalizedContainer)) {
    throw new Error('containerPath contains unsupported characters');
  }

  return {
    hostPath: normalizedHost,
    containerPath: normalizedContainer,
  };
}

export function validateContainerImageName(image: string): string {
  const trimmed = image.trim();
  if (!trimmed || trimmed.length > 180) {
    throw new Error('Invalid container image name');
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{1,179}$/.test(trimmed)) {
    throw new Error('Container image contains forbidden characters');
  }
  return trimmed;
}

