#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const STRICT_PG = process.argv.includes('--strict-pg');
const STRICT_ENV = process.argv.includes('--strict-env');
const ROOT = process.cwd();

function walk(dir, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'docs-site') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, results);
    } else if (/\.(ts|tsx|mjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

const violations = [];
const serverFiles = [path.join(ROOT, 'server.ts'), ...walk(path.join(ROOT, 'server'))].filter((f) =>
  fs.existsSync(f)
);
const clientFiles = walk(path.join(ROOT, 'src'));

// Rule 1: Client code must never import server modules
for (const file of clientFiles) {
  const rel = path.relative(ROOT, file);
  const content = fs.readFileSync(file, 'utf8');
  if (/from\s+['"](\.\.\/)+server\//.test(content)) {
    violations.push(`${rel}: client code must not import from server/ (use shared/ instead)`);
  }
}

// Rule 2: No raw console.log/warn/error/info in server runtime (except logger.ts & CLI scripts)
const consoleExcluded = new Set([
  'server/logger.ts',
  'server/db/migrate.ts',
  'server/seedCatalog.ts',
  'server/openapi.ts',
]);
for (const file of serverFiles) {
  const rel = path.relative(ROOT, file);
  if (consoleExcluded.has(rel)) continue;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, idx) => {
    if (/\bconsole\.(log|info|warn|error|debug)\s*\(/.test(line) && !line.trim().startsWith('//')) {
      violations.push(`${rel}:${idx + 1}: use structured logger from server/logger.ts instead of console.*`);
    }
  });
}

// Rule 3: Centralized process.env reads (enabled with --strict-env)
if (STRICT_ENV) {
  const allowedEnvFiles = new Set(['server/config.ts', 'server/logger.ts', 'server/executor.ts']);
  for (const file of serverFiles) {
    const rel = path.relative(ROOT, file);
    if (allowedEnvFiles.has(rel)) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      if (/\bprocess\.env\b/.test(line) && !line.trim().startsWith('//')) {
        violations.push(`${rel}:${idx + 1}: read configuration via server/config.ts instead of process.env`);
      }
    });
  }
}

// Rule 4: Single PostgreSQL 18 dialect & repository isolation (enabled in Cycle 4 with --strict-pg)
if (STRICT_PG) {
  for (const file of serverFiles) {
    const rel = path.relative(ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    if (content.includes('node:sqlite') || content.includes('DatabaseSync')) {
      violations.push(`${rel}: forbidden node:sqlite / DatabaseSync reference after PG 18 cutover`);
    }
    const inDbLayer = rel.startsWith('server/db/');
    if (!inDbLayer) {
      if (/\.prepare\s*\(/.test(content) || /\bdb\.exec\s*\(/.test(content)) {
        violations.push(`${rel}: direct SQL execution forbidden outside server/db/ repositories`);
      }
    }
  }
}

if (violations.length > 0) {
  process.stderr.write(`Architecture check failed with ${violations.length} violation(s):\n`);
  for (const v of violations) {
    process.stderr.write(`  - ${v}\n`);
  }
  process.exit(1);
}

process.stdout.write(
  `Architecture check passed (${serverFiles.length} server files, ${clientFiles.length} client files checked${STRICT_PG ? ', strict-pg' : ''}${STRICT_ENV ? ', strict-env' : ''}).\n`
);
