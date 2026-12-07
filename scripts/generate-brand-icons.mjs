#!/usr/bin/env node
/**
 * CronForge Cross-Platform Brand Icon & Installer Asset Generator
 *
 * Zero native dependencies (pure Node.js + zlib). Rasterizes the exact
 * CronForge Login screen emblem (cobalt rounded square + white precision
 * C-ring & clock hands + emerald sync dot) into:
 *  - installer/assets/cronforge-icon-1024.png  (macOS .icns master & Linux .deb)
 *  - installer/assets/cronforge-icon-512.png
 *  - installer/assets/cronforge-icon-256.png
 *  - installer/assets/cronforge.ico            (Windows multi-size 16..256px ICO)
 *  - installer/assets/cronforge-wizard-sidebar.bmp (164x314 24-bit Inno Setup banner)
 *  - installer/assets/cronforge-wizard-small.bmp   (55x58 24-bit Inno Setup small icon)
 *  - public/brand/cronforge-icon-512.png
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = process.cwd();
const assetsDir = path.join(root, 'installer', 'assets');
const publicBrandDir = path.join(root, 'public', 'brand');

fs.mkdirSync(assetsDir, { recursive: true });
fs.mkdirSync(publicBrandDir, { recursive: true });

// CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeBmp24(width, height, rgba) {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowStride * height;
  const fileSize = 54 + pixelBytes;
  const buf = Buffer.alloc(fileSize);

  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(0, 30);
  buf.writeUInt32LE(pixelBytes, 34);
  buf.writeInt32LE(2835, 38);
  buf.writeInt32LE(2835, 42);

  for (let y = 0; y < height; y++) {
    const dstY = height - 1 - y; // bottom-up BMP
    const dstRow = 54 + dstY * rowStride;
    for (let x = 0; x < width; x++) {
      const srcIdx = (y * width + x) * 4;
      const a = rgba[srcIdx + 3] / 255;
      const r = Math.round(rgba[srcIdx] * a + 15 * (1 - a));
      const g = Math.round(rgba[srcIdx + 1] * a + 23 * (1 - a));
      const b = Math.round(rgba[srcIdx + 2] * a + 42 * (1 - a));
      const dstIdx = dstRow + x * 3;
      buf[dstIdx] = b;
      buf[dstIdx + 1] = g;
      buf[dstIdx + 2] = r;
    }
  }
  return buf;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/**
 * Exact 64x64 viewBox geometry matching src/components/BrandMark.tsx
 * and public/brand/cronforge-icon.svg:
 *  - Rounded cobalt square [2..62], rx=15, gradient #3B82F6 -> #1D4ED8
 *  - Subtle inner border (#93C5FD @ 35%)
 *  - White open precision cron C-arc (cx=32, cy=32, r=16, gap +-41 deg on right)
 *  - White hands (32,22 -> 32,32 -> 39.5,36.5)
 *  - Emerald sync dot (cx=46, cy=32, r=3.6, #34D399)
 */
function sampleLoginBrandIcon(u, v) {
  const x = u * 64;
  const y = v * 64;

  // Rounded box centered at (32, 32), half-size 30, radius 15
  const dBox = sdRoundedBox(x - 32, y - 32, 30, 30, 15);
  if (dBox > 0.6) {
    return [0, 0, 0, 0];
  }

  // Smooth edge anti-aliasing
  const alpha = dBox > -0.6 ? Math.round(((0.6 - dBox) / 1.2) * 255) : 255;

  // Diagonal cobalt gradient #3B82F6 (59,130,246) -> #1D4ED8 (29,78,216)
  const gT = Math.max(0, Math.min(1, ((x - 6) + (y - 4)) / 108));
  let r = Math.round(59 + (29 - 59) * gT);
  let g = Math.round(130 + (78 - 130) * gT);
  let b = Math.round(246 + (216 - 246) * gT);

  // Subtle inner highlight border at dBox in [-2.2, -0.3]
  if (dBox >= -2.2 && dBox <= -0.3) {
    const ba = 0.32;
    r = Math.round(r * (1 - ba) + 147 * ba);
    g = Math.round(g * (1 - ba) + 197 * ba);
    b = Math.round(b * (1 - ba) + 253 * ba);
  }

  // Open C-arc (center 32,32, radius 16, stroke-width 4.6 => half-width 2.3)
  const dx = x - 32;
  const dy = y - 32;
  const distC = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx); // -PI..PI; right gap is |angle| < 0.715 rad (~41 deg)
  const gapAngle = 0.715;
  let dArc;
  if (Math.abs(angle) >= gapAngle) {
    dArc = Math.abs(distC - 16);
  } else {
    const capX = 32 + Math.cos(gapAngle) * 16;
    const capY1 = 32 - Math.sin(gapAngle) * 16;
    const capY2 = 32 + Math.sin(gapAngle) * 16;
    dArc = Math.min(Math.hypot(x - capX, y - capY1), Math.hypot(x - capX, y - capY2));
  }

  // Hands: (32,22 -> 32,32) and (32,32 -> 39.5,36.5), stroke-width 4.4 => half-width 2.2
  const dHand1 = distToSegment(x, y, 32, 22, 32, 32);
  const dHand2 = distToSegment(x, y, 32, 32, 39.5, 36.5);
  const dWhite = Math.min(dArc - 2.3, dHand1 - 2.2, dHand2 - 2.2);

  if (dWhite <= 0.5) {
    const wa = dWhite <= -0.5 ? 1 : (0.5 - dWhite);
    r = Math.round(r * (1 - wa) + 255 * wa);
    g = Math.round(g * (1 - wa) + 255 * wa);
    b = Math.round(b * (1 - wa) + 255 * wa);
  }

  // Emerald sync dot at (46, 32), radius 3.6 (#34D399 = 52,211,153)
  const dDot = Math.hypot(x - 46, y - 32) - 3.6;
  if (dDot <= 0.5) {
    const da = dDot <= -0.5 ? 1 : (0.5 - dDot);
    r = Math.round(r * (1 - da) + 52 * da);
    g = Math.round(g * (1 - da) + 211 * da);
    b = Math.round(b * (1 - da) + 153 * da);
  }

  return [r, g, b, alpha];
}

function renderIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const samples = size <= 64 ? 3 : 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / size;
          const v = (y + (sy + 0.5) / samples) / size;
          const [r, g, b, a] = sampleLoginBrandIcon(u, v);
          rAcc += r;
          gAcc += g;
          bAcc += b;
          aAcc += a;
        }
      }
      const n = samples * samples;
      const idx = (y * size + x) * 4;
      buf[idx] = Math.round(rAcc / n);
      buf[idx + 1] = Math.round(gAcc / n);
      buf[idx + 2] = Math.round(bAcc / n);
      buf[idx + 3] = Math.round(aAcc / n);
    }
  }
  return buf;
}

function buildWindowsIco(pngFrames) {
  const count = pngFrames.length;
  const header = Buffer.alloc(6 + count * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  let offset = header.length;
  const chunks = [header];

  for (let i = 0; i < count; i++) {
    const { size, png } = pngFrames[i];
    const entryOffset = 6 + i * 16;
    header[entryOffset] = size >= 256 ? 0 : size;
    header[entryOffset + 1] = size >= 256 ? 0 : size;
    header[entryOffset + 2] = 0;
    header[entryOffset + 3] = 0;
    header.writeUInt16LE(1, entryOffset + 4);
    header.writeUInt16LE(32, entryOffset + 6);
    header.writeUInt32LE(png.length, entryOffset + 8);
    header.writeUInt32LE(offset, entryOffset + 12);
    offset += png.length;
    chunks.push(png);
  }
  return Buffer.concat(chunks);
}

function renderInnoSidebarBmp(width, height) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const t = y / height;
      const isRightAccent = x >= width - 3;
      rgba[idx] = isRightAccent ? 37 : Math.round(15 + t * 10);
      rgba[idx + 1] = isRightAccent ? 99 : Math.round(23 + t * 14);
      rgba[idx + 2] = isRightAccent ? 235 : Math.round(42 + t * 22);
      rgba[idx + 3] = 255;
    }
  }

  const iconSize = 96;
  const iconRgba = renderIconRgba(iconSize);
  const ox = Math.floor((width - iconSize) / 2);
  const oy = 48;
  for (let y = 0; y < iconSize; y++) {
    for (let x = 0; x < iconSize; x++) {
      const sIdx = (y * iconSize + x) * 4;
      const alpha = iconRgba[sIdx + 3] / 255;
      if (alpha <= 0) continue;
      const dIdx = ((oy + y) * width + (ox + x)) * 4;
      rgba[dIdx] = Math.round(iconRgba[sIdx] * alpha + rgba[dIdx] * (1 - alpha));
      rgba[dIdx + 1] = Math.round(iconRgba[sIdx + 1] * alpha + rgba[dIdx + 1] * (1 - alpha));
      rgba[dIdx + 2] = Math.round(iconRgba[sIdx + 2] * alpha + rgba[dIdx + 2] * (1 - alpha));
    }
  }
  return encodeBmp24(width, height, rgba);
}

function renderInnoSmallBmp(width, height) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 248;
    rgba[i + 1] = 250;
    rgba[i + 2] = 252;
    rgba[i + 3] = 255;
  }
  const iconSize = 46;
  const iconRgba = renderIconRgba(iconSize);
  const ox = Math.floor((width - iconSize) / 2);
  const oy = Math.floor((height - iconSize) / 2);
  for (let y = 0; y < iconSize; y++) {
    for (let x = 0; x < iconSize; x++) {
      const sIdx = (y * iconSize + x) * 4;
      const alpha = iconRgba[sIdx + 3] / 255;
      if (alpha <= 0) continue;
      const dIdx = ((oy + y) * width + (ox + x)) * 4;
      rgba[dIdx] = Math.round(iconRgba[sIdx] * alpha + rgba[dIdx] * (1 - alpha));
      rgba[dIdx + 1] = Math.round(iconRgba[sIdx + 1] * alpha + rgba[dIdx + 1] * (1 - alpha));
      rgba[dIdx + 2] = Math.round(iconRgba[sIdx + 2] * alpha + rgba[dIdx + 2] * (1 - alpha));
    }
  }
  return encodeBmp24(width, height, rgba);
}

console.log('[CronForge Brand] Generating cross-platform installer icons from Login emblem...');

const icoSizes = [16, 32, 48, 64, 128, 256];
const icoFrames = icoSizes.map((size) => ({
  size,
  png: encodePngRgba(size, size, renderIconRgba(size)),
}));

fs.writeFileSync(path.join(assetsDir, 'cronforge.ico'), buildWindowsIco(icoFrames));

const png256 = icoFrames.find((f) => f.size === 256).png;
const png512 = encodePngRgba(512, 512, renderIconRgba(512));
const png1024 = encodePngRgba(1024, 1024, renderIconRgba(1024));

fs.writeFileSync(path.join(assetsDir, 'cronforge-icon-256.png'), png256);
fs.writeFileSync(path.join(assetsDir, 'cronforge-icon-512.png'), png512);
fs.writeFileSync(path.join(assetsDir, 'cronforge-icon-1024.png'), png1024);
fs.writeFileSync(path.join(publicBrandDir, 'cronforge-icon-512.png'), png512);

fs.writeFileSync(path.join(assetsDir, 'cronforge-wizard-sidebar.bmp'), renderInnoSidebarBmp(164, 314));
fs.writeFileSync(path.join(assetsDir, 'cronforge-wizard-small.bmp'), renderInnoSmallBmp(55, 58));

console.log('[CronForge Brand] Done — all installer icons match the Login emblem.');
