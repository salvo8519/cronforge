import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs-site');
const MODE = process.argv[2] === 'serve' ? 'serve' : 'build';

function resolveZensicalCommand() {
  const candidates = [
    { bin: 'zensical', prefix: [] },
    { bin: 'uvx', prefix: ['zensical'] },
    { bin: '/tmp/uv-bin/uvx', prefix: ['zensical'] },
  ];
  for (const c of candidates) {
    const check = spawnSync(c.bin, [...c.prefix, '--version'], { stdio: 'pipe' });
    if (check.status === 0) return c;
  }
  throw new Error(
    'Zensical CLI not found. Install it with `pip install zensical` or `uv tool install zensical`, then retry.'
  );
}

const cmd = resolveZensicalCommand();

/**
 * Copies docs-site/docs/_shared/* (stylesheets, images) into docs/en and docs/it. The shared
 * files are kept once in git; the per-language copies are gitignored and refreshed on every run.
 */
function copyShared() {
  const sharedDir = path.join(DOCS_DIR, 'docs', '_shared');
  for (const locale of ['en', 'it']) {
    for (const entry of fs.readdirSync(sharedDir)) {
      const target = path.join(DOCS_DIR, 'docs', locale, entry);
      fs.rmSync(target, { recursive: true, force: true });
      fs.cpSync(path.join(sharedDir, entry), target, { recursive: true });
    }
  }
}

copyShared();

if (MODE === 'serve') {
  console.log('[docs:dev] Serving Zensical English portal (live reload)...');
  execFileSync(cmd.bin, [...cmd.prefix, 'serve', '-f', 'zensical.toml'], {
    cwd: DOCS_DIR,
    stdio: 'inherit',
  });
} else {
  const siteDir = path.join(DOCS_DIR, 'site');
  fs.rmSync(siteDir, { recursive: true, force: true });

  console.log('[docs:build] Building Zensical English portal -> docs-site/site/ ...');
  execFileSync(cmd.bin, [...cmd.prefix, 'build', '-f', 'zensical.toml'], {
    cwd: DOCS_DIR,
    stdio: 'inherit',
  });

  console.log('[docs:build] Building Zensical Italian portal -> docs-site/site/it/ ...');
  execFileSync(cmd.bin, [...cmd.prefix, 'build', '-f', 'zensical.it.toml'], {
    cwd: DOCS_DIR,
    stdio: 'inherit',
  });

  // Ensure static Scalar HTML and OpenAPI 3.1 JSON files are present in both locales
  for (const [srcLocale, dstDir] of [
    ['en', siteDir],
    ['it', path.join(siteDir, 'it')],
  ]) {
    const srcRoot = path.join(DOCS_DIR, 'docs', srcLocale);
    fs.copyFileSync(path.join(srcRoot, 'scalar.html'), path.join(dstDir, 'scalar.html'));
    fs.mkdirSync(path.join(dstDir, 'openapi'), { recursive: true });
    for (const specName of ['cronforge-openapi.en.json', 'cronforge-openapi.it.json']) {
      fs.copyFileSync(path.join(srcRoot, 'openapi', specName), path.join(dstDir, 'openapi', specName));
    }
  }

  console.log('[docs:build] Bilingual Zensical site (EN + IT + Scalar) built successfully at docs-site/site/');
}
