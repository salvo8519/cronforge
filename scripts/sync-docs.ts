import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ControlPlaneDb } from '../server/db.js';
import { loadMigrationFiles } from '../server/db/migrate.js';
import { buildOpenApiSpec, renderScalarDocsHtml } from '../server/openapi.js';
import { ALL_PERMISSIONS } from '../server/types.js';
import { getRegisteredDomainModels, JOB_RUNTIMES } from '../server/validation.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const DOCS_ROOT = path.join(ROOT, 'docs-site');
const EN_DIR = path.join(DOCS_ROOT, 'docs', 'en');
const IT_DIR = path.join(DOCS_ROOT, 'docs', 'it');
const EN_GEN_DIR = path.join(EN_DIR, 'generated');
const IT_GEN_DIR = path.join(IT_DIR, 'generated');

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function escapeMd(val: string): string {
  return val.replace(/\|/g, '\\|').replace(/\n/g, ' ').trim();
}

interface DiscoveredRoute {
  method: string;
  path: string;
  permission: string;
  source: string;
}

function scanExpressRoutes(): DiscoveredRoute[] {
  const files = [
    path.join(ROOT, 'server', 'platform.ts'),
    ...fs
      .readdirSync(path.join(ROOT, 'server', 'routes'))
      .filter((f) => f.endsWith('.ts'))
      .sort()
      .map((f) => path.join(ROOT, 'server', 'routes', f)),
  ];

  const routeRegex = /app\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]([^\n{]*)/g;
  const routes: DiscoveredRoute[] = [];

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file);
    let match: RegExpExecArray | null;
    while ((match = routeRegex.exec(content)) !== null) {
      const method = match[1].toUpperCase();
      const routePath = match[2];
      const middlewareChunk = match[3] ?? '';
      const permMatch = middlewareChunk.match(/requirePermission\(\s*['"`]([^'"`]+)['"`]\s*\)/);
      const isAgent = middlewareChunk.includes('authenticateAgent');
      const isAuth = middlewareChunk.includes('authenticate');
      const permission = permMatch
        ? `\`${permMatch[1]}\``
        : isAgent
          ? '`agent-token`'
          : isAuth
            ? '`authenticated`'
            : '`public / custom`';

      routes.push({ method, path: routePath, permission, source: rel });
    }
  }

  return routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

interface EnvEntry {
  key: string;
  defaultValue: string;
  description: string;
  category: string;
}

function parseEnvExample(): EnvEntry[] {
  const envFile = path.join(ROOT, '.env.example');
  const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
  const entries: EnvEntry[] = [];
  let commentBuf: string[] = [];

  const inferCategory = (key: string): string => {
    if (key.startsWith('DEV_MAILPIT_') || key.startsWith('DEV_SFTPGO_')) return 'Dev / Staging Sandbox (docker-compose.dev-tools.yml)';
    if (key.startsWith('GARAGE_S3_') || key.startsWith('NATS_')) return 'High-Scale Messaging & Object Storage';
    if (
      key.includes('DB') ||
      key.includes('DATABASE') ||
      key.includes('PG_') ||
      key.includes('POSTGRES_') ||
      key === 'CRONFORGE_DATA_DIR' ||
      key === 'MIGRATE_ON_START'
    ) {
      return 'Persistence & High Availability';
    }
    if (key.includes('MASTER_KEY') || key.includes('ADMIN_PASSWORD') || key.includes('DEMO') || key.includes('FRAME') || key.includes('SIGNING')) {
      return 'Security & Cryptography';
    }
    if (key.includes('AGENT') || key.includes('EXECUTION') || key.includes('RUST_RUNNER')) return 'Execution & Remote Agents';
    return 'Core Control Plane';
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      commentBuf = [];
      continue;
    }
    if (line.startsWith('#')) {
      const text = line.replace(/^#+\s*/, '');
      if (text && !text.startsWith('CronForge Enterprise') && !text.startsWith('Copy to .env')) {
        commentBuf.push(text);
      }
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0) {
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1');
      const desc = commentBuf
        .join(' ')
        .replace(new RegExp(`^${key}\\s*:\\s*`, 'i'), '')
        .trim();
      entries.push({
        key,
        defaultValue: val === '' ? '(unset)' : val,
        description: desc || 'Configuration parameter.',
        category: inferCategory(key),
      });
      commentBuf = [];
    }
  }

  return entries;
}

interface RoleSeedRow {
  id: string;
  name: string;
  description: string;
  permissions: string[];
}

async function extractRbacMatrix(): Promise<RoleSeedRow[]> {
  const store = await ControlPlaneDb.create({
    memory: true,
    masterKey: crypto.randomBytes(32).toString('hex'),
  });
  try {
    const rows = await store.repos.identity.listRoles();
    return rows
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        permissions: JSON.parse(r.permissionsJson) as string[],
      }));
  } finally {
    await store.close();
  }
}

interface MetricInfo {
  name: string;
  type: string;
  help: string;
}

function extractPrometheusMetrics(): MetricInfo[] {
  const src = fs.readFileSync(path.join(ROOT, 'server', 'metrics.ts'), 'utf8');
  const helpMap = new Map<string, string>();
  const typeMap = new Map<string, string>();

  for (const m of src.matchAll(/# HELP ([a-zA-Z0-9_]+)\s+([^'"`\n]+)/g)) {
    helpMap.set(m[1], m[2].trim());
  }
  for (const m of src.matchAll(/# TYPE ([a-zA-Z0-9_]+)\s+([a-zA-Z]+)/g)) {
    typeMap.set(m[1], m[2].trim());
  }

  return Array.from(helpMap.keys()).map((name) => ({
    name,
    type: typeMap.get(name) ?? 'gauge',
    help: helpMap.get(name) ?? '',
  }));
}

function buildApiRoutesDoc(routes: DiscoveredRoute[], locale: 'en' | 'it'): string {
  const isIt = locale === 'it';
  const rows = routes
    .map((r) => `| \`${r.method}\` | \`${r.path}\` | ${r.permission} | \`${r.source}\` |`)
    .join('\n');

  return `<!-- AUTO-GENERATED BY scripts/sync-docs.ts — DO NOT EDIT MANUALLY -->

# ${isIt ? 'Catalogo Rotte REST API' : 'REST API Route Inventory'}

!!! info "${isIt ? 'Generato automaticamente dalla codebase' : 'Auto-generated from codebase'}"
    ${
      isIt
        ? `Questa pagina è sincronizzata automaticamente tramite \`npm run docs:sync\` scansionando \`server/platform.ts\` e tutti i router in \`server/routes/\`. Rotte rilevate: **${routes.length}**. Per esplorare e testare i payload in modo interattivo, apri l'[**API Reference Interattiva (Scalar)**](../api-reference.md).`
        : `This page is automatically synchronized via \`npm run docs:sync\` by scanning \`server/platform.ts\` and all routers under \`server/routes/\`. Discovered routes: **${routes.length}**. For interactive live request testing, open the [**Interactive API Reference (Scalar)**](../api-reference.md).`
    }

| ${isIt ? 'Metodo' : 'Method'} | Endpoint | ${isIt ? 'Permesso / Auth' : 'Permission / Auth'} | ${isIt ? 'Modulo Sorgente' : 'Source Module'} |
|---|---|---|---|
${rows}
`;
}

function buildEnvDoc(entries: EnvEntry[], locale: 'en' | 'it'): string {
  const isIt = locale === 'it';
  const byCategory = new Map<string, EnvEntry[]>();
  for (const e of entries) {
    const list = byCategory.get(e.category) ?? [];
    list.push(e);
    byCategory.set(e.category, list);
  }

  const sections = Array.from(byCategory.entries())
    .map(([cat, list]) => {
      const table = list
        .map((e) => `| \`${e.key}\` | \`${escapeMd(e.defaultValue)}\` | ${escapeMd(e.description)} |`)
        .join('\n');
      return `## ${cat}\n\n| ${isIt ? 'Variabile' : 'Variable'} | Default | ${isIt ? 'Descrizione' : 'Description'} |\n|---|---|---|\n${table}`;
    })
    .join('\n\n');

  return `<!-- AUTO-GENERATED BY scripts/sync-docs.ts — DO NOT EDIT MANUALLY -->

# ${isIt ? 'Variabili di Ambiente' : 'Environment Variables'}

!!! info "${isIt ? 'Generato automaticamente dalla codebase' : 'Auto-generated from codebase'}"
    ${
      isIt
        ? `Estratto automaticamente da \`.env.example\` (**${entries.length}** parametri configurabili). Esegui \`npm run docs:sync\` dopo aver modificato \`.env.example\`.`
        : `Automatically extracted from \`.env.example\` (**${entries.length}** configurable parameters). Run \`npm run docs:sync\` whenever \`.env.example\` changes.`
    }

${sections}
`;
}

function buildRbacDoc(roles: RoleSeedRow[], locale: 'en' | 'it'): string {
  const isIt = locale === 'it';
  const roleSummary = roles
    .map(
      (r) =>
        `| \`${r.id}\` | **${escapeMd(r.name)}** | ${r.permissions.length} / ${ALL_PERMISSIONS.length} | ${escapeMd(r.description)} |`
    )
    .join('\n');

  const headerCols = roles.map((r) => `\`${r.id}\``).join(' | ');
  const sepCols = roles.map(() => ':---:').join(' | ');
  const matrixRows = ALL_PERMISSIONS.map((perm) => {
    const cells = roles.map((r) => (r.permissions.includes(perm) ? '✓' : '—')).join(' | ');
    return `| \`${perm}\` | ${cells} |`;
  }).join('\n');

  return `<!-- AUTO-GENERATED BY scripts/sync-docs.ts — DO NOT EDIT MANUALLY -->

# ${isIt ? 'Matrice Ruoli e Permessi RBAC' : 'RBAC Roles & Permissions Matrix'}

!!! info "${isIt ? 'Generato automaticamente dalla codebase' : 'Auto-generated from codebase'}"
    ${
      isIt
        ? `Sincronizzato direttamente da \`ALL_PERMISSIONS\` (\`server/types.ts\`) e dai ruoli di sistema inizializzati in \`server/db.ts\` (**${ALL_PERMISSIONS.length}** permessi granulari, **${roles.length}** ruoli predefiniti estensibili da UI/API).`
        : `Synchronized directly from \`ALL_PERMISSIONS\` (\`server/types.ts\`) and system seed roles in \`server/db.ts\` (**${ALL_PERMISSIONS.length}** fine-grained permissions, **${roles.length}** built-in roles extensible via UI/API).`
    }

## ${isIt ? 'Ruoli di Sistema Predefiniti' : 'Built-In System Roles'}

| Role ID | ${isIt ? 'Nome' : 'Name'} | ${isIt ? 'Permessi' : 'Permissions'} | ${isIt ? 'Descrizione' : 'Description'} |
|---|---|---|---|
${roleSummary}

## ${isIt ? 'Matrice Completa dei Permessi' : 'Full Permission Matrix'}

| ${isIt ? 'Permesso' : 'Permission'} | ${headerCols} |
|---|${sepCols}|
${matrixRows}
`;
}

function buildMigrationsAndModelsDoc(locale: 'en' | 'it'): string {
  const isIt = locale === 'it';
  const migrationFiles = loadMigrationFiles();
  const migRows = migrationFiles
    .map((m) => {
      const sha = m.checksumSha256.slice(0, 16);
      const stmtCount = m.sql
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter((s) => s.length > 0).length;
      return `| \`v${m.version}\` | \`${m.name}\` | PostgreSQL 18 | Forward-only | \`${sha}...\` | ${stmtCount} SQL statements |`;
    })
    .join('\n');

  const models = getRegisteredDomainModels();
  const modelList = models.map((m) => `- \`${m}\``).join('\n');
  const runtimeList = JOB_RUNTIMES.map((r) => `\`${r}\``).join(', ');

  return `<!-- AUTO-GENERATED BY scripts/sync-docs.ts — DO NOT EDIT MANUALLY -->

# ${isIt ? 'Migrazioni Schema e Modelli Zod' : 'Schema Migrations & Zod Models'}

!!! info "${isIt ? 'Generato automaticamente dalla codebase' : 'Auto-generated from codebase'}"
    ${
      isIt
        ? `Estratto automaticamente da \`server/db/migrations/\` (**${migrationFiles.length}** migrazioni SQL PostgreSQL 18 generate da Drizzle ORM) e \`server/validation.ts\` (**${models.length}** schemi Zod registrati).`
        : `Automatically extracted from \`server/db/migrations/\` (**${migrationFiles.length}** PostgreSQL 18 SQL migrations generated by Drizzle ORM) and \`server/validation.ts\` (**${models.length}** registered Zod schemas).`
    }

## ${isIt ? 'Migrazioni Database Versionate (Anti-Drift SHA-256)' : 'Versioned Database Migrations (SHA-256 Drift Detection)'}

| Version | Name | Dialect | Policy | SHA-256 Prefix | ${isIt ? 'Dettagli' : 'Details'} |
|---|---|---|---|---|---|
${migRows}

## ${isIt ? 'Runtime Job Supportati' : 'Supported Job Runtimes'}

${runtimeList}

## ${isIt ? 'Registro Modelli di Validazione Zod' : 'Registered Zod Validation Models'}

${modelList}
`;
}

function buildMetricsDoc(metrics: MetricInfo[], locale: 'en' | 'it'): string {
  const isIt = locale === 'it';
  const rows = metrics
    .map((m) => `| \`${m.name}\` | \`${m.type}\` | ${escapeMd(m.help)} |`)
    .join('\n');

  return `<!-- AUTO-GENERATED BY scripts/sync-docs.ts — DO NOT EDIT MANUALLY -->

# ${isIt ? 'Metriche Prometheus e Osservabilità' : 'Prometheus Metrics & Observability'}

!!! info "${isIt ? 'Generato automaticamente dalla codebase' : 'Auto-generated from codebase'}"
    ${
      isIt
        ? `Estratto direttamente da \`server/metrics.ts\` (**${metrics.length}** serie Prometheus). L'endpoint \`GET /metrics\` supporta protezione con Bearer Token dedicato (\`cf_metrics_...\`) configurabile da *Enterprise Security → Cluster HA & Endpoints*.`
        : `Automatically extracted from \`server/metrics.ts\` (**${metrics.length}** Prometheus metrics). The \`GET /metrics\` endpoint supports dedicated Bearer Token protection (\`cf_metrics_...\`) configurable from *Enterprise Security → Cluster HA & Endpoints*.`
    }

| ${isIt ? 'Metrica' : 'Metric'} | Type | ${isIt ? 'Descrizione' : 'Description'} |
|---|---|---|
${rows}
`;
}

async function main(): Promise<void> {
  ensureDir(EN_GEN_DIR);
  ensureDir(IT_GEN_DIR);
  ensureDir(path.join(EN_DIR, 'openapi'));
  ensureDir(path.join(IT_DIR, 'openapi'));

  // 1. Export bilingual OpenAPI 3.1 JSON specs + static Scalar explorers for Zensical (EN + IT)
  const specEn = buildOpenApiSpec('http://localhost:3000', 'en');
  const specIt = buildOpenApiSpec('http://localhost:3000', 'it');

  const enJson = `${JSON.stringify(specEn, null, 2)}\n`;
  const itJson = `${JSON.stringify(specIt, null, 2)}\n`;

  fs.writeFileSync(path.join(EN_DIR, 'openapi', 'cronforge-openapi.en.json'), enJson, 'utf8');
  fs.writeFileSync(path.join(EN_DIR, 'openapi', 'cronforge-openapi.it.json'), itJson, 'utf8');
  fs.writeFileSync(path.join(IT_DIR, 'openapi', 'cronforge-openapi.en.json'), enJson, 'utf8');
  fs.writeFileSync(path.join(IT_DIR, 'openapi', 'cronforge-openapi.it.json'), itJson, 'utf8');

  fs.writeFileSync(
    path.join(EN_DIR, 'scalar.html'),
    renderScalarDocsHtml({
      locale: 'en',
      isStatic: true,
      specUrlEn: './openapi/cronforge-openapi.en.json',
      specUrlIt: './openapi/cronforge-openapi.it.json',
      docsHomeUrl: './',
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(IT_DIR, 'scalar.html'),
    renderScalarDocsHtml({
      locale: 'it',
      isStatic: true,
      specUrlEn: './openapi/cronforge-openapi.en.json',
      specUrlIt: './openapi/cronforge-openapi.it.json',
      docsHomeUrl: './',
    }),
    'utf8'
  );

  // 2. Gather live codebase metadata
  const routes = scanExpressRoutes();
  const envEntries = parseEnvExample();
  const roles = await extractRbacMatrix();
  const metrics = extractPrometheusMetrics();
  const migrationCount = loadMigrationFiles().length;

  // 3. Write bilingual Zensical-formatted generated reference pages
  const files: Array<[string, (loc: 'en' | 'it') => string]> = [
    ['api-routes.md', (loc) => buildApiRoutesDoc(routes, loc)],
    ['environment-variables.md', (loc) => buildEnvDoc(envEntries, loc)],
    ['rbac-matrix.md', (loc) => buildRbacDoc(roles, loc)],
    ['migrations-and-models.md', (loc) => buildMigrationsAndModelsDoc(loc)],
    ['prometheus-metrics.md', (loc) => buildMetricsDoc(metrics, loc)],
  ];

  for (const [filename, renderer] of files) {
    fs.writeFileSync(path.join(EN_GEN_DIR, filename), renderer('en'), 'utf8');
    fs.writeFileSync(path.join(IT_GEN_DIR, filename), renderer('it'), 'utf8');
  }

  console.log(
    `[docs:sync] Exported Bilingual OpenAPI 3.1 (${Object.keys(specEn.paths).length} paths EN/IT) + Scalar HTML, ${routes.length} Express routes, ${envEntries.length} env vars, ${roles.length} RBAC roles (${ALL_PERMISSIONS.length} perms), ${migrationCount} PG18 migrations, ${getRegisteredDomainModels().length} Zod models, and ${metrics.length} Prometheus metrics.`
  );
}

main().catch((err) => {
  console.error('[docs:sync] FATAL:', err);
  process.exit(1);
});
