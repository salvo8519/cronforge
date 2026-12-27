#!/usr/bin/env node
/**
 * CronForge Standalone Cross-Platform Release Packager (Windows / macOS arm64 & x64 / Linux)
 *
 * Produces a zero-prerequisite staged release directory containing:
 *  - Prebuilt Control Plane UI (dist/)
 *  - Compiled standalone ESM bundles: app/control-plane.mjs & app/agent-worker.mjs (no tsx/tsc needed)
 *  - Minimal runtime package.json (only production server/connector dependencies)
 *  - Optional embedded private Node.js 26 runtime binary (--node-bin)
 *  - Optional compiled native rust-runner binary (--rust-bin)
 *  - Official CronForge brand icons (.ico, .png, .svg)
 *  - OS launchers (start-control-plane.{sh,cmd,ps1}, launch-desktop.vbs, start-agent.{sh,cmd,ps1})
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { builtinModules } from 'node:module';
import { build as esbuild } from 'esbuild';

const root = process.cwd();

function parseArgs(argv) {
  const opts = {
    platform: process.platform,
    arch: process.arch,
    version: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
    nodeBin: '',
    rustBin: '',
    outDir: '',
    installProdDeps: false,
    skipBuild: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--platform' && argv[i + 1]) opts.platform = argv[++i];
    else if (arg === '--arch' && argv[i + 1]) opts.arch = argv[++i];
    else if (arg === '--version' && argv[i + 1]) opts.version = argv[++i].replace(/^v/, '');
    else if (arg === '--node-bin' && argv[i + 1]) opts.nodeBin = argv[++i];
    else if (arg === '--rust-bin' && argv[i + 1]) opts.rustBin = argv[++i];
    else if (arg === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg === '--install-prod-deps') opts.installProdDeps = true;
    else if (arg === '--skip-build') opts.skipBuild = true;
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const isWinTarget = opts.platform === 'win32' || opts.platform === 'windows';
const outDir = opts.outDir
  ? path.resolve(root, opts.outDir)
  : path.join(root, 'release', `cronforge-${opts.platform}-${opts.arch}`);

console.log(`[CronForge Packager] Target: ${opts.platform}/${opts.arch} v${opts.version}`);

// 1. Ensure brand icons & frontend bundle are fresh
if (!opts.skipBuild) {
  console.log('[CronForge Packager] Generating brand icons...');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'generate-brand-icons.mjs')], {
    stdio: 'inherit',
    cwd: root,
  });

  console.log('[CronForge Packager] Building frontend bundle (vite build)...');
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npmCmd, ['run', 'build'], { stdio: 'inherit', cwd: root });
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, 'app'), { recursive: true });
fs.mkdirSync(path.join(outDir, 'config'), { recursive: true });
fs.mkdirSync(path.join(outDir, 'data'), { recursive: true });
fs.mkdirSync(path.join(outDir, 'assets'), { recursive: true });

// 2. Compile TypeScript Control Plane, Migrator & Agent into standalone ESM JS bundles
console.log('[CronForge Packager] Compiling standalone Node 26 bundles (Control Plane + Migrator + Remote Agent)...');
const bundleResults = [];
for (const [entry, outName] of [
  ['server.ts', 'control-plane.mjs'],
  [path.join('server', 'db', 'migrate.ts'), 'migrate.mjs'],
  [path.join('agent', 'worker.ts'), 'agent-worker.mjs'],
]) {
  bundleResults.push(
    await esbuild({
      entryPoints: [path.join(root, entry)],
      outfile: path.join(outDir, 'app', outName),
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node26',
      packages: 'external',
      sourcemap: false,
      metafile: true,
    })
  );
}

// 3. Copy built UI, SQL migrations & example configuration
const migrationsSrc = path.join(root, 'server', 'db', 'migrations');
if (fs.existsSync(migrationsSrc)) {
  fs.cpSync(migrationsSrc, path.join(outDir, 'app', 'migrations'), { recursive: true });
}
for (const rel of ['dist', '.env.example']) {
  const src = path.join(root, rel);
  if (fs.existsSync(src)) {
    fs.cpSync(src, path.join(outDir, rel), { recursive: true });
  }
}

// 4. Write minimal production package.json (excludes React, Vite, TypeScript, tsx).
// The runtime dependencies are exactly the packages the two bundles import (from the esbuild
// metafile), pinned to the versions in package-lock.json that CI tested. A hand-written list
// drifted from the code and shipped a release that could not start.
const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const rootLock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const packageNameOf = (specifier) => {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
};
// Imported only by the development branch of server.ts (Vite dev middleware); never loaded when
// NODE_ENV=production, so it stays out of the release. Listed by name on purpose: any other
// dynamic import is kept, so a production package can never go missing silently.
const DEV_ONLY_PACKAGES = new Set(['vite']);
const importedPackages = new Set();
for (const result of bundleResults) {
  for (const output of Object.values(result.metafile.outputs)) {
    for (const imp of output.imports) {
      if (imp.external && !imp.path.startsWith('node:') && !builtinModules.includes(imp.path)) {
        const name = packageNameOf(imp.path);
        if (imp.kind === 'dynamic-import' && DEV_ONLY_PACKAGES.has(name)) continue;
        importedPackages.add(name);
      }
    }
  }
}
const runtimeDeps = {};
for (const name of [...importedPackages].sort()) {
  if (!rootPkg.dependencies?.[name]) {
    throw new Error(`Bundled code imports "${name}", which is not a runtime dependency in package.json`);
  }
  const locked = rootLock.packages?.[`node_modules/${name}`]?.version;
  if (!locked) {
    throw new Error(`"${name}" is missing from package-lock.json; run npm install first`);
  }
  runtimeDeps[name] = locked;
}
console.log(`[CronForge Packager] Runtime dependencies (${Object.keys(runtimeDeps).length}): ${Object.keys(runtimeDeps).join(', ')}`);
fs.writeFileSync(
  path.join(outDir, 'package.json'),
  JSON.stringify(
    {
      name: 'cronforge-runtime',
      version: opts.version,
      private: true,
      type: 'module',
      scripts: {
        start: 'node app/control-plane.mjs',
        migrate: 'node app/migrate.mjs',
        agent: 'node app/agent-worker.mjs',
      },
      dependencies: runtimeDeps,
    },
    null,
    2
  )
);

if (opts.installProdDeps) {
  console.log('[CronForge Packager] Installing pruned production dependencies...');
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npmCmd, ['install', '--omit=dev', '--no-audit', '--no-fund'], {
    stdio: 'inherit',
    cwd: outDir,
  });
}

// 5. Copy brand icons & Windows native service manager into staged package
const assetFiles = [
  ['installer/assets/cronforge.ico', 'cronforge.ico'],
  ['installer/assets/cronforge-icon-512.png', 'assets/cronforge-icon-512.png'],
  ['installer/assets/cronforge-icon-1024.png', 'assets/cronforge-icon-1024.png'],
  ['public/brand/cronforge-icon.svg', 'assets/cronforge-icon.svg'],
  ...(isWinTarget ? [['installer/windows/manage-windows-service.ps1', 'manage-windows-service.ps1']] : []),
];
for (const [srcRel, dstRel] of assetFiles) {
  const src = path.join(root, srcRel);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(outDir, dstRel));
  }
}

// 6. Embed private portable Node.js 26 runtime if supplied
let bundledNode = false;
if (opts.nodeBin) {
  const resolvedNode = path.resolve(root, opts.nodeBin);
  if (!fs.existsSync(resolvedNode)) {
    throw new Error(`--node-bin path does not exist: ${resolvedNode}`);
  }
  fs.mkdirSync(path.join(outDir, 'runtime'), { recursive: true });
  const targetNodeName = isWinTarget ? 'node.exe' : 'node';
  const dstNode = path.join(outDir, 'runtime', targetNodeName);
  fs.copyFileSync(resolvedNode, dstNode);
  if (!isWinTarget) fs.chmodSync(dstNode, 0o755);
  bundledNode = true;
  console.log(`[CronForge Packager] Embedded private Node.js runtime: runtime/${targetNodeName}`);
}

// 7. Embed native rust-runner binary if supplied or already built
const rustBinName = isWinTarget ? 'rust-runner.exe' : 'rust-runner';
const rustBinSrc = opts.rustBin
  ? path.resolve(root, opts.rustBin)
  : path.join(root, 'rust-runner', 'target', 'release', rustBinName);
let bundledRust = false;
if (fs.existsSync(rustBinSrc)) {
  fs.mkdirSync(path.join(outDir, 'bin'), { recursive: true });
  const dstRust = path.join(outDir, 'bin', rustBinName);
  fs.copyFileSync(rustBinSrc, dstRust);
  if (!isWinTarget) fs.chmodSync(dstRust, 0o755);
  bundledRust = true;
  console.log(`[CronForge Packager] Embedded native rust-runner: bin/${rustBinName}`);
} else {
  console.log('[CronForge Packager] rust-runner binary not present; using built-in Node 26 sandbox.');
}

// 8. Generate OS-native launchers (always prefer private ./runtime/node first)
const unixStartCp = `#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
NODE_BIN="node"
if [[ -x "./runtime/node" ]]; then
  NODE_BIN="$SCRIPT_DIR/runtime/node"
fi
ENV_FILE="\${CRONFORGE_ENV_FILE:-$SCRIPT_DIR/config/cronforge.env}"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi
if [[ -z "\${CRONFORGE_MASTER_KEY:-}" ]]; then
  mkdir -p "$(dirname "$ENV_FILE")"
  NEW_KEY="$("$NODE_BIN" -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  umask 077
  printf 'CRONFORGE_MASTER_KEY=%s\\n' "$NEW_KEY" >> "$ENV_FILE"
  chmod 600 "$ENV_FILE" || true
  export CRONFORGE_MASTER_KEY="$NEW_KEY"
fi
export NODE_ENV=production
export PORT="\${PORT:-3000}"
export CRONFORGE_DATA_DIR="\${CRONFORGE_DATA_DIR:-$SCRIPT_DIR/data/pg18}"
if [[ -x "./bin/rust-runner" ]]; then
  export EXECUTION_BACKEND=rust
  export RUST_RUNNER_BIN="$SCRIPT_DIR/bin/rust-runner"
fi
exec "$NODE_BIN" "$SCRIPT_DIR/app/control-plane.mjs"
`;
fs.writeFileSync(path.join(outDir, 'start-control-plane.sh'), unixStartCp, { mode: 0o755 });

const unixStartAgent = `#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
if [[ -f "./config/cronforge.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "./config/cronforge.env"
  set +a
fi
NODE_BIN="node"
if [[ -x "./runtime/node" ]]; then
  NODE_BIN="$SCRIPT_DIR/runtime/node"
fi
exec "$NODE_BIN" "$SCRIPT_DIR/app/agent-worker.mjs" "$@"
`;
fs.writeFileSync(path.join(outDir, 'start-agent.sh'), unixStartAgent, { mode: 0o755 });

// Windows CMD & PowerShell launchers + Desktop silent browser launcher
const winStartCpCmd = `@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
set "NODE_BIN=node"
if exist "%~dp0runtime\\node.exe" set "NODE_BIN=%~dp0runtime\\node.exe"
if exist "%~dp0config\\cronforge.env" (
  for /f "usebackq tokens=1,* delims==" %%A in ("%~dp0config\\cronforge.env") do (
    if not "%%A"=="" if not "%%A:~0,1%"=="#" set "%%A=%%B"
  )
)
if "%CRONFORGE_MASTER_KEY%"=="" (
  if not exist "%~dp0config" mkdir "%~dp0config"
  for /f "usebackq delims=" %%K in (\`"%NODE_BIN%" -e "console.log(require('crypto').randomBytes(32).toString('hex'))"\`) do set "CRONFORGE_MASTER_KEY=%%K"
  >>"%~dp0config\\cronforge.env" echo CRONFORGE_MASTER_KEY=!CRONFORGE_MASTER_KEY!
)
set "NODE_ENV=production"
if "%PORT%"=="" set "PORT=3000"
if "%CRONFORGE_DATA_DIR%"=="" set "CRONFORGE_DATA_DIR=%~dp0data\\pg18"
if exist "%~dp0bin\\rust-runner.exe" (
  set "EXECUTION_BACKEND=rust"
  set "RUST_RUNNER_BIN=%~dp0bin\\rust-runner.exe"
)
"%NODE_BIN%" "%~dp0app\\control-plane.mjs"
`;
fs.writeFileSync(path.join(outDir, 'start-control-plane.cmd'), winStartCpCmd);

const winStartAgentCmd = `@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
if exist "%~dp0config\\cronforge.env" (
  for /f "usebackq tokens=1,* delims==" %%A in ("%~dp0config\\cronforge.env") do (
    if not "%%A"=="" if not "%%A:~0,1%"=="#" set "%%A=%%B"
  )
)
set "NODE_BIN=node"
if exist "%~dp0runtime\\node.exe" set "NODE_BIN=%~dp0runtime\\node.exe"
if "%*"=="" (
  if not "%CRONFORGE_SERVER%"=="" (
    if not "%CRONFORGE_ENROLL_TOKEN%"=="" (
      "%NODE_BIN%" "%~dp0app\\agent-worker.mjs" --server "%CRONFORGE_SERVER%" --enroll-token "%CRONFORGE_ENROLL_TOKEN%" --name "%CRONFORGE_AGENT_NAME%"
      exit /b %ERRORLEVEL%
    )
    "%NODE_BIN%" "%~dp0app\\agent-worker.mjs" --server "%CRONFORGE_SERVER%" --name "%CRONFORGE_AGENT_NAME%"
    exit /b %ERRORLEVEL%
  )
)
"%NODE_BIN%" "%~dp0app\\agent-worker.mjs" %*
`;
fs.writeFileSync(path.join(outDir, 'start-agent.cmd'), winStartAgentCmd);

const winStartCpPs1 = `$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (Test-Path ".\\config\\cronforge.env") {
  Get-Content ".\\config\\cronforge.env" | Where-Object { $_ -and -not $_.StartsWith("#") } | ForEach-Object {
    $parts = $_.Split("=", 2)
    if ($parts.Length -eq 2) { [Environment]::SetEnvironmentVariable($parts[0].Trim(), $parts[1].Trim(), "Process") }
  }
}
$env:NODE_ENV = "production"
if (-not $env:PORT) { $env:PORT = "3000" }
if (-not $env:CRONFORGE_DATA_DIR) { $env:CRONFORGE_DATA_DIR = Join-Path $PSScriptRoot "data\\pg18" }
if (Test-Path ".\\bin\\rust-runner.exe") {
  $env:EXECUTION_BACKEND = "rust"
  $env:RUST_RUNNER_BIN = Join-Path $PSScriptRoot "bin\\rust-runner.exe"
}
$nodeBin = if (Test-Path ".\\runtime\\node.exe") { Join-Path $PSScriptRoot "runtime\\node.exe" } else { "node" }
& $nodeBin (Join-Path $PSScriptRoot "app\\control-plane.mjs")
`;
fs.writeFileSync(path.join(outDir, 'start-control-plane.ps1'), winStartCpPs1);

const winStartAgentPs1 = `$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$nodeBin = if (Test-Path ".\\runtime\\node.exe") { Join-Path $PSScriptRoot "runtime\\node.exe" } else { "node" }
& $nodeBin (Join-Path $PSScriptRoot "app\\agent-worker.mjs") @args
`;
fs.writeFileSync(path.join(outDir, 'start-agent.ps1'), winStartAgentPs1);

// Windows Desktop/Start Menu smart launcher (starts Control Plane quietly if not running & opens browser)
const winDesktopLauncher = `@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
set "PORT=3000"
if exist "%~dp0config\\cronforge.env" (
  for /f "usebackq tokens=1,* delims==" %%A in ("%~dp0config\\cronforge.env") do (
    if /I "%%A"=="PORT" set "PORT=%%B"
  )
)
powershell -NoProfile -WindowStyle Hidden -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:%PORT%/api/v1/health | Out-Null; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  start "CronForge Control Plane" /MIN "%~dp0start-control-plane.cmd"
  timeout /t 2 /nobreak >nul
)
start "" "http://127.0.0.1:%PORT%"
`;
fs.writeFileSync(path.join(outDir, 'CronForge-Launcher.cmd'), winDesktopLauncher);

// 9. Write manifest & bundle SHA-256 verification file
const manifest = {
  product: 'CronForge Enterprise Control Plane & On-Prem Agent',
  version: opts.version,
  builtAt: new Date().toISOString(),
  platform: opts.platform,
  arch: opts.arch,
  bundledPrivateNode: bundledNode,
  bundledRustRunner: bundledRust,
  nativeConnectors: ['native_files', 'native_sftp', 'native_email'],
  host: os.hostname(),
};
fs.writeFileSync(path.join(outDir, 'release-manifest.json'), JSON.stringify(manifest, null, 2));

const keyFiles = ['app/control-plane.mjs', 'app/migrate.mjs', 'app/agent-worker.mjs', 'cronforge.ico'];
if (bundledRust) keyFiles.push(`bin/${rustBinName}`);
const checksums = keyFiles
  .filter((rel) => fs.existsSync(path.join(outDir, rel)))
  .map((rel) => {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(outDir, rel))).digest('hex');
    return `${hash}  ${rel}`;
  });
fs.writeFileSync(path.join(outDir, 'BUNDLE-SHA256SUMS.txt'), `${checksums.join('\n')}\n`);

console.log(`[CronForge Packager] Standalone release staged at: ${outDir}`);
