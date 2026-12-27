# Deployment, Scaling & Operations

CronForge uses a single **PostgreSQL 18** dialect across every environment: start in 60 seconds on a single laptop or VM with embedded **PGlite 0.5.17** (PostgreSQL 18.7 in `./data/pg18`), then promote to a redundant multi-node PostgreSQL 18 HA cluster when workload density or compliance demands grow.

## 1. Local Development (Zero-Config Embedded PostgreSQL 18 via PGlite)

```bash
git clone https://github.com/salvo8519/cronforge.git
cd cronforge
cp .env.example .env
npm ci
npm run dev   # or: make dev
```

Open `http://localhost:3000`. The live bilingual **Scalar API Reference** is immediately available at `http://localhost:3000/api/docs` (EN/IT toggle in the header).

## 2. Single-Host Production Hardening

Before exposing CronForge outside localhost, set the required security variables (see the full auto-generated [Environment Variables](../generated/environment-variables.md)):

```bash
export NODE_ENV=production
export CRONFORGE_MASTER_KEY="$(openssl rand -hex 32)"
export CRONFORGE_INITIAL_ADMIN_PASSWORD="<strong-unique-password>"
export ALLOW_DEMO_LOGIN=false
export STRICT_FRAME_OPTIONS=true

npm ci
npm run build
npm start
```

### Production Hardening Checklist
- Terminate TLS 1.3 at a reverse proxy (Caddy, Nginx, Envoy, or cloud ALB).
- Store `CRONFORGE_MASTER_KEY` in an external secret manager (Vault, AWS Secrets Manager, GCP Secret Manager) rather than disk `.env` files.
- Enable Bearer token protection on `/metrics` and auth gating on `/api/docs` from *Security → Cluster*.
- Schedule encrypted backup snapshots (`POST /api/v1/security/backups`) to off-host storage and periodically verify Audit Log hash-chain integrity (`GET /api/v1/audit/verify`).

## 3. High-Scale HA Cluster (`PostgreSQL 18` + `Caddy` + `NATS JetStream` + `Garage S3`)

```bash
export CRONFORGE_MASTER_KEY="$(openssl rand -hex 32)"
export POSTGRES_PASSWORD="$(openssl rand -base64 24)"
export POSTGRES_APP_PASSWORD="$(openssl rand -base64 24)"
# Replace placeholder RPC/admin tokens in garage.toml before booting
docker compose -f docker-compose.highscale.yml up -d --build
```

The compose stack runs `cronforge-migrate` once as the schema owner (`cf_owner`) with a PostgreSQL advisory lock before starting two `cronforge-api` replicas (behind `caddy:2-alpine` on port `3000` with SSE streaming support) and `cronforge-scheduler` under the least-privilege `cf_app` runtime role.

### Control-Plane Role Split (`CRONFORGE_ROLE`)
- `CRONFORGE_ROLE=api`: Stateless HTTP/SSE pods behind a load balancer.
- `CRONFORGE_ROLE=scheduler`: Active/standby scheduler pods coordinated via PostgreSQL HA leader leases.
- `CRONFORGE_ROLE=worker`: Local/container execution workers consuming NATS JetStream work queues.
- `CRONFORGE_ROLE=all`: Unified single-process mode (default for standalone nodes).

## 4. Dev / Staging Connector Sandbox (`Mailpit` & `SFTPGo`)

To test `native_email` (SMTP) and `native_sftp` (SSH2/SFTP) jobs locally or in staging without touching production mail relays or partner file servers, CronForge includes an opt-in sandbox defined only in `docker-compose.dev-tools.yml`, so it is **never part of the production stack**:

```bash
# Set required sandbox credentials in .env (DEV_MAILPIT_USER/PASS, DEV_SFTPGO_ADMIN_USER/PASS)
# Option A: Alongside the high-scale Compose stack
docker compose -f docker-compose.highscale.yml -f docker-compose.dev-tools.yml up -d

# Option B: Standalone alongside local `npm run dev`
docker compose -f docker-compose.dev-tools.yml up -d
```

- **Loopback-only ports**: Mailpit (`127.0.0.1:1025` SMTP / `127.0.0.1:8025` Webmail) and SFTPGo (`127.0.0.1:2022` SFTP / `127.0.0.1:8085` Admin UI) never bind to `0.0.0.0`.
- **SFTP-only hardening**: Plaintext FTP is explicitly disabled in SFTPGo (`SFTPGO_FTPD__BINDINGS__0__PORT=0`).
- **Schedule Governance**: Every job receives a standard RFC 4122 UUID v4 identifier and supports optional guided/manual cron authoring, national holiday calendars (`IT`, `EU`, `US`), custom blackout windows, and misfire policies (`SKIP`, `RUN_ONCE`, `CATCH_UP`).

## 5. Maintaining the Documentation (Single-Maintainer Workflow)

This documentation portal is engineered so a single developer keeps all technical references 100% synchronized with the codebase automatically:

```bash
# 1. Extract bilingual OpenAPI 3.1, routes, env vars, RBAC matrix, migrations & metrics
npm run docs:sync

# 2. Preview documentation locally with instant reload (requires `pip install zensical` or `uvx zensical`)
npm run docs:dev

# 3. Build static bilingual documentation (EN + IT + Scalar) into docs-site/site/
npm run docs:build
```

Every push to `main` triggers `.github/workflows/docs-pages.yml`, which runs `npm run docs:sync` + `npm run docs:build` and publishes both English (`/`) and Italian (`/it/`) sites plus the interactive Scalar explorer to **GitHub Pages**.
