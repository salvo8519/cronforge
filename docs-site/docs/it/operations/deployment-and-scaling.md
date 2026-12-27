# Deploy, Scalabilità e Operazioni

CronForge usa un unico dialetto **PostgreSQL 18** in ogni ambiente: avvio in 60 secondi su un singolo laptop o VM con **PGlite 0.5.17** integrato (PostgreSQL 18.7 in `./data/pg18`), fino alla promozione verso un cluster HA PostgreSQL 18 multi-nodo quando crescono volumi o requisiti di compliance.

## 1. Sviluppo Locale (PostgreSQL 18 Integrato Zero-Config via PGlite)

```bash
git clone https://github.com/salvo8519/cronforge.git
cd cronforge
cp .env.example .env
npm ci
npm run dev   # oppure: make dev
```

Apri `http://localhost:3000`. La **Scalar API Reference** live bilingue è immediatamente raggiungibile su `http://localhost:3000/api/docs?lang=it`.

## 2. Hardening Produzione su Singolo Host

Prima di esporre CronForge fuori da localhost, imposta le variabili di sicurezza richieste (consulta le [Variabili di Ambiente](../generated/environment-variables.md) auto-generate):

```bash
export NODE_ENV=production
export CRONFORGE_MASTER_KEY="$(openssl rand -hex 32)"
export CRONFORGE_INITIAL_ADMIN_PASSWORD="<password-casuale-robusta>"
export ALLOW_DEMO_LOGIN=false
export STRICT_FRAME_OPTIONS=true

npm ci
npm run build
npm start
```

### Checklist di Hardening in Produzione
- Termina TLS 1.3 su un reverse proxy (Caddy, Nginx, Envoy o ALB cloud).
- Custodisci `CRONFORGE_MASTER_KEY` in un secret manager esterno (Vault, AWS Secrets Manager, GCP Secret Manager) anziché su file `.env` su disco.
- Attiva la protezione Bearer Token su `/metrics` e l'autenticazione su `/api/docs` da *Sicurezza → Cluster*.
- Pianifica snapshot di backup cifrati (`POST /api/v1/security/backups`) verso storage esterno e verifica periodicamente l'integrità della catena hash dell'Audit Log (`GET /api/v1/audit/verify`).

## 3. Cluster HA High-Scale (`PostgreSQL 18` + `Caddy` + `NATS JetStream` + `Garage S3`)

```bash
export CRONFORGE_MASTER_KEY="$(openssl rand -hex 32)"
export POSTGRES_PASSWORD="$(openssl rand -base64 24)"
export POSTGRES_APP_PASSWORD="$(openssl rand -base64 24)"
# Sostituisci i token placeholder in garage.toml prima dell'avvio
docker compose -f docker-compose.highscale.yml up -d --build
```

Lo stack Compose esegue una volta il servizio `cronforge-migrate` come proprietario dello schema (`cf_owner`) con advisory lock PostgreSQL prima di avviare le due repliche `cronforge-api` (dietro `caddy:2-alpine` sulla porta `3000` con supporto streaming SSE) e `cronforge-scheduler` con il ruolo applicativo a privilegi minimi `cf_app`.

### Separazione dei Ruoli del Control Plane (`CRONFORGE_ROLE`)
- `CRONFORGE_ROLE=api`: Pod HTTP/SSE stateless dietro un load balancer.
- `CRONFORGE_ROLE=scheduler`: Pod scheduler active/standby coordinati via leader lease su PostgreSQL.
- `CRONFORGE_ROLE=worker`: Worker di esecuzione locali/container che consumano code NATS JetStream.
- `CRONFORGE_ROLE=all`: Modalità unificata single-process (default per nodi standalone).

## 4. Sandbox Connettori Dev / Staging (`Mailpit` e `SFTPGo`)

Per testare i job `native_email` (SMTP) e `native_sftp` (SSH2/SFTP) in locale o in staging senza coinvolgere server mail o SFTP di produzione, CronForge include una sandbox opzionale definita solo in `docker-compose.dev-tools.yml`, quindi **mai parte dello stack di produzione**:

```bash
# Imposta le credenziali nel file .env (DEV_MAILPIT_USER/PASS, DEV_SFTPGO_ADMIN_USER/PASS)
# Opzione A: Insieme allo stack high-scale
docker compose -f docker-compose.highscale.yml -f docker-compose.dev-tools.yml up -d

# Opzione B: Standalone insieme a `npm run dev` in locale
docker compose -f docker-compose.dev-tools.yml up -d
```

- **Solo su loopback**: Mailpit (`127.0.0.1:1025` SMTP / `127.0.0.1:8025` Webmail) e SFTPGo (`127.0.0.1:2022` SFTP / `127.0.0.1:8085` Admin UI) non vengono mai esposti su `0.0.0.0`.
- **Solo SFTP cifrato**: Il protocollo FTP in chiaro è disabilitato in SFTPGo (`SFTPGO_FTPD__BINDINGS__0__PORT=0`).
- **Governance pianificazioni**: Ogni job utilizza un identificativo univoco UUID v4 (RFC 4122) e supporta costruttore cron guidato/manuale opzionale, calendari festivi (`IT`, `EU`, `US`), finestre di esclusione personalizzate e misfire policy (`SKIP`, `RUN_ONCE`, `CATCH_UP`).

## 5. Manutenzione della Documentazione (Workflow per Singolo Maintainer)

Questo portale di documentazione è progettato affinché un solo ingegnere mantenga tutte le reference tecniche sincronizzate al 100% con la codebase in modo automatico:

```bash
# 1. Estrae OpenAPI 3.1 bilingue, route, env var, matrice RBAC, migrazioni e metriche
npm run docs:sync

# 2. Avvia l'anteprima locale con hot reload (richiede `pip install zensical` o `uvx zensical`)
npm run docs:dev

# 3. Compila la documentazione statica bilingue (EN + IT + Scalar) in docs-site/site/
npm run docs:build
```

Ogni push su `main` attiva `.github/workflows/docs-pages.yml`, che esegue automaticamente `npm run docs:sync` + `npm run docs:build` e pubblica i portali Inglese (`/`) e Italiano (`/it/`) insieme a Scalar su **GitHub Pages**.
