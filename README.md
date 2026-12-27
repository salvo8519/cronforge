<div align="center">

<img src="./docs-site/assets/cronforge-banner.svg" alt="CronForge — Enterprise automation and job orchestration" width="100%" />

<p>
  <strong>English</strong> &nbsp;·&nbsp; <a href="./README.it.md">Italiano</a>
</p>

<h2>The self-hosted automation control plane for enterprise operations.</h2>

<p>
  Your teams define the schedules and workflows. CronForge runs them reliably —<br />
  with holiday calendars, live logs, encrypted secrets, RBAC, and cryptographic audit trails on your own infrastructure.
</p>

<p>
  <a href="https://github.com/salvo8519/cronforge/actions/workflows/ci.yml"><img src="https://github.com/salvo8519/cronforge/actions/workflows/ci.yml/badge.svg" alt="CronForge CI" /></a>
  <a href="https://salvo8519.github.io/cronforge/"><img src="./docs-site/assets/badges/docs-en-it.svg" alt="Docs EN · IT" /></a>
  <a href="https://salvo8519.github.io/cronforge/scalar.html"><img src="./docs-site/assets/badges/api-openapi.svg" alt="OpenAPI 3.1 Scalar" /></a>
  <a href="./LICENSE"><img src="./docs-site/assets/badges/license-apache.svg" alt="License Apache-2.0" /></a>
</p>

<p>
  <a href="https://www.typescriptlang.org/"><img src="./docs-site/assets/badges/typescript.svg" alt="TypeScript Strict" /></a>
  <a href="https://nodejs.org/"><img src="./docs-site/assets/badges/nodejs.svg" alt="Node.js 26 LTS" /></a>
  <a href="https://react.dev/"><img src="./docs-site/assets/badges/react.svg" alt="React 19" /></a>
  <a href="https://www.rust-lang.org/"><img src="./docs-site/assets/badges/rust-runner.svg" alt="Rust PGID Runner" /></a>
  <a href="https://www.postgresql.org/"><img src="./docs-site/assets/badges/storage.svg" alt="PostgreSQL 18 and PGlite" /></a>
  <a href="#async-result-delivery-claim-check-artifacts--pluggable-event-bus"><img src="./docs-site/assets/badges/event-bus.svg" alt="NATS and Kafka Ready" /></a>
</p>

<p>
  <a href="https://salvo8519.github.io/cronforge/">Documentation</a> ·
  <a href="https://salvo8519.github.io/cronforge/scalar.html">API&nbsp;Reference</a> ·
  <a href="#product-showcase">Product&nbsp;Showcase</a> ·
  <a href="#technical--backend-architecture">Architecture</a> ·
  <a href="#quick-start-local-development">Quick&nbsp;Start</a>
</p>

</div>

---

Every organization depends on dozens of recurring operational processes: exporting daily accounting files from an ERP, exchanging orders and invoices over SFTP with banks or suppliers, emailing scheduled management reports, archiving documents, synchronizing databases, or running overnight system checks. In most companies, these processes end up scattered across undocumented server scripts, manual tasks, and fragmented cloud tools — meaning silent failures go unnoticed until a customer or manager calls, credentials get copied into plain text, and compliance audits turn into guesswork.

**CronForge** solves this problem by bringing every recurring business and IT automation into **one centralized, self-hosted control plane** designed with the clarity of an enterprise ERP (organized into **Operations**, **Governance**, and **Security**). Instead of chasing broken scripts across servers, teams get full visibility, ready-to-use business automation templates, safe recovery when something fails, and verifiable compliance out of the box — with complete data sovereignty and zero per-execution SaaS fees.

### What CronForge Lets You Do
- **Centralize & Standardize Recurring Automations**: Replace scattered `crontab` entries and fragile manual scripts with a single governed catalog featuring ready-to-use enterprise templates (ERP exports, SFTP transfers, automated email reports, archives, API checks, database maintenance) covering ~80% of common corporate workflows.
- **Schedule Around Real Business Calendars**: Plan jobs through a guided visual builder or standard cron expressions, automatically skipping national holidays (`IT`, `EU`, `US`) and custom blackout windows, with explicit recovery policies (`SKIP`, `RUN_ONCE`, `CATCH_UP`) if a server was offline.
- **Monitor Live & Recover Failures in One Click**: Watch live execution output in real time, inspect version history with instant rollback, receive immediate notifications on failures, and replay failed runs from the Failure Queue (Dead Letter Queue) with optional parameter overrides.
- **Automate Multi-Step Business Workflows**: Chain dependent processes visually (for example: *Extract from ERP → Validate → Archive → Upload via SFTP → Email confirmation*) so downstream steps only run when upstream steps succeed, passing structured data automatically without exposing secrets.
- **Protect Credentials & Prove Compliance**: Store passwords, API tokens, and private keys in an encrypted Vault with automatic log redaction (`***REDACTED***`), control exactly who can view, run, or edit every module via a customizable Role & Responsibility Matrix, and verify every historical action through a tamper-evident Audit Log.
- **Connect Hybrid Cloud & On-Premises Environments Safely**: Execute tasks across cloud servers, local folders/NAS, SFTP servers, email relays, and private branch-office networks without opening inbound firewall ports.

### Business Impact by Problem Area

| Business Challenge | How CronForge Solves It | Tangible Outcome |
|---|---|---|
| **Silent Failures & "Shadow" Scripts** | One catalog with real-time logs, version diffs/rollback, Failure Queue replay, and signed webhook alerts. | Eliminates blind spots and cuts incident recovery from hours to seconds. |
| **Isolated Corporate Networks & Branch Sites** | Outbound-only Remote Agents connect private LANs, NAS storage, and factories without inbound firewall rules. | Automates hybrid cloud + on-prem workflows while keeping network perimeters locked down. |
| **Security & Audit Pressure** | Encrypted Vault, zero-downtime key rotation, Role Responsibility Matrix, SSO/MFA, and tamper-evident Audit Log. | Audit-ready governance for finance, manufacturing, healthcare, and regulated enterprises. |
| **SaaS Lock-In & Unpredictable Costs** | Self-hosted under **Apache License 2.0**; starts on a single host and scales horizontally with no per-run fees. | Predictable total cost of ownership with 100% code and data ownership. |
| **High Maintenance on Custom Scripts** | Built-in native connectors for **SFTP**, **Email (SMTP)**, **ZIP/TAR.GZ archives**, and **HTTP**, plus container sandboxes. | Far fewer brittle wrapper scripts and faster onboarding for operations and consulting teams. |

### Who CronForge Is Built For
- **Operations & IT Managers**: Gain a single, understandable dashboard showing what ran, what succeeded, what failed, and who changed what — without having to SSH into servers.
- **Platform, DevOps & Data Teams**: Orchestrate multi-step ETL/ELT workflows, container batch jobs, backups, and ERP integrations with modern APIs, metrics, and distributed tracing.
- **Technical Consultants & System Integrators**: Deliver a production-grade, **Apache 2.0**-licensed automation foundation for client engagements with full architectural sovereignty.

---

## Product Showcase

### Interactive Platform Tour

<p align="center">
  <img src="./docs-site/assets/cronforge-demo.gif" alt="CronForge — Interactive Platform Tour (Dashboard, Jobs, Schedule, Live Logs, RBAC, Cluster HA, Audit)" width="100%" />
  <br />
  <em>End-to-end walkthrough of the CronForge ERP control plane: real-time Dashboard, Jobs catalog, guided Schedule builder, Live Log streaming, RBAC Responsibility Matrix, Cluster HA controls, and cryptographic Audit verification.</em>
</p>

### Main Control Plane — Dashboard

<p align="center">
  <img src="docs/assets/showcase.png" alt="CronForge Main Dashboard — KPIs, Upcoming Executions, Recent Runs & Collapsible ERP Sidebar" width="100%" />
  <br />
  <em><strong>Dashboard</strong> — Instant executive and operational visibility: active jobs, 24h success rate, open failures, upcoming scheduled executions, recent run sparkline, and the collapsible three-pillar ERP navigation (<strong>Operations</strong>, <strong>Governance</strong>, <strong>Security</strong>).</em>
</p>

### Key Modules at a Glance

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs-site/assets/screen-jobs.png" alt="CronForge Jobs Catalog & Native Connectors" width="100%" />
      <br /><br />
      <strong>1. Jobs — Automation Catalog &amp; Native Connectors</strong><br />
      Centralized catalog covering Bash, Python, Node.js, PowerShell, HTTP, container jobs, and zero-shell native connectors (<code>SFTP</code>, <code>Email/SMTP</code>, <code>ZIP/TAR.GZ</code>) with instant filtering, version history, and visual DAG switching.
    </td>
    <td width="50%" valign="top">
      <img src="./docs-site/assets/screen-schedule.png" alt="CronForge Guided Schedule Builder, Holiday Calendars & Blackout Windows" width="100%" />
      <br /><br />
      <strong>2. Schedule — Guided Builder, Holidays &amp; Blackouts</strong><br />
      Plan frequencies visually or with 5-field cron expressions, automatically skip national holiday calendars (<code>IT</code>, <code>EU</code>, <code>US</code>) and custom blackout windows, configure misfire recovery policies, and preview the next 5 valid runs.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs-site/assets/screen-runs.png" alt="CronForge Runs History & Real-Time SSE Log Drawer" width="100%" />
      <br /><br />
      <strong>3. Runs — Live Log Streaming &amp; Traceability</strong><br />
      Inspect execution status, exit codes, durations, worker isolation, and OpenTelemetry trace IDs alongside a real-time SSE terminal drawer with instant log search, re-run, and <code>.txt</code> download.
    </td>
    <td width="50%" valign="top">
      <img src="./docs-site/assets/screen-roles.png" alt="CronForge RBAC Roles & Responsibility Matrix" width="100%" />
      <br /><br />
      <strong>4. Roles — Enterprise RBAC Responsibility Matrix</strong><br />
      Define custom roles and toggle granular read, write, execute, and delete permissions across every module (Jobs, Runs, Failures, Secrets, Security, Audit) with lockout protection for administrators.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs-site/assets/screen-secrets.png" alt="CronForge AES-256-GCM Encrypted Secrets Vault" width="100%" />
      <br /><br />
      <strong>5. Secrets — Encrypted AES-256-GCM Vault</strong><br />
      Protect passwords, API keys, and SFTP/SMTP credentials with versioned envelope encryption and automatic <code>***REDACTED***</code> masking across stdout, stderr, XCom payloads, and diagnostics.
    </td>
    <td width="50%" valign="top">
      <img src="./docs-site/assets/screen-audit.png" alt="CronForge Tamper-Evident SHA-256 & Merkle Audit Log" width="100%" />
      <br /><br />
      <strong>6. Audit — Cryptographically Verifiable Ledger</strong><br />
      Immutable operational history chained via <code>SHA-256</code> hashes and sealed in periodic <strong>Merkle batches</strong>, offering one-click integrity verification for enterprise compliance and security audits.
    </td>
  </tr>
</table>

---

## Why It Matters Architecturally

Beyond its clean ERP-style interface, CronForge is engineered as a **production-grade distributed system** rather than a simple cron wrapper:

1. **Single-Dialect PostgreSQL 18 Elasticity (Zero-Config to HA)**: Boots in seconds on a single host using embedded **PGlite** (`0.5.17`, PostgreSQL `18.7`), yet the exact same Drizzle schema, SQL migrations, and async repositories split cleanly across stateless roles (`CRONFORGE_ROLE=all|api|scheduler|worker`) to scale horizontally on **PostgreSQL 18 HA** (with advisory-locked migrations, least-privilege `cf_app` role, and leader-election leases), **NATS JetStream**, **Deuxfleurs Garage S3**, and a **Caddy** reverse proxy — with zero application rewrites.
2. **Defense-in-Depth Security Engineering**:
   - **Envelope Encryption & Key Rotation**: Secrets, webhook keys, and backups are encrypted with `AES-256-GCM` using `HKDF-SHA256` versioned keys supporting atomic zero-downtime rotation and domain-separated subkeys.
   - **Network & Filesystem Hardening**: Dual-stack IPv4/IPv6 SSRF guards block private networks, NAT64, IPv4-mapped IPv6, and cloud metadata endpoints; allowlisted host mounts are canonicalized with `realpath` to prevent symlink escapes; HTTP/S3 calls reject unsafe redirects.
   - **Supply-Chain & Fleet Trust**: Remote Agents authenticate via single-use enrollment tokens, support Mutual TLS (`mTLS`) certificate pinning, and verify asymmetric **Ed25519-signed** software releases before upgrading.
   - **Cryptographic & Database-Enforced Auditability**: Every administrative and operational action is linked in a `SHA-256` hash chain anchored with periodic **Merkle batches**, while PostgreSQL enforces append-only (`SELECT`, `INSERT` only) privileges on audit tables for the runtime `cf_app` role.
3. **Deterministic Process Isolation**: Workloads can run in hardened ephemeral containers (`Docker`/`Podman` with `--read-only --cap-drop=ALL`), native zero-shell connectors, or an optional native **Rust Runner** (`Unix PGID` / `Windows Job Objects`) that cleanly terminates entire grandchild process trees on timeout or cancellation.
4. **Enterprise System-to-System Integration (Zero Lock-In)**: External ERPs and microservices can trigger jobs idempotently (`Idempotency-Key`), pull versioned structured results (`cronforge.result.v1`) with explicit acknowledgement (`ACK`), fetch heavy outputs via S3 **Claim-Check pre-signed URLs**, and stream lifecycle events through a **Transactional Outbox** supporting both **NATS JetStream** natively and **Kafka / Redpanda** with zero hard JVM dependency.

---

## Technical Summary

| Dimension | Implementation Details |
|---|---|
| **Frontend Control Plane** | React 19, TypeScript (strict), Tailwind CSS 4, collapsible 3-pillar ERP sidebar (**Operations**, **Governance**, **Security**), bilingual UI (`EN`/`IT`), live SSE log drawer, visual DAG canvas, Command Palette (`Cmd/Ctrl+K`). |
| **Backend & API** | Node.js 26 LTS, Express 5, modular domain routers (`server/routes/*`), Zod runtime validation, global JSON error handling, versioned v1 JSON envelope, programmatic bilingual **OpenAPI 3.1** + interactive **Scalar** explorer (`/api/docs`). |
| **Persistence & Migrations** | Single **PostgreSQL 18** dialect via Drizzle ORM (`server/db/schema/*`, `server/db/repositories/*`) running on embedded **PGlite 0.5.17** (PG `18.7`) locally and **PostgreSQL 18** in HA, with advisory-locked SHA-256 migrations (`npm run db:migrate`) and least-privilege `cf_app` role. |
| **Execution & Connectors** | Multi-runtime executor (`Bash`, `Python`, `Node.js`, `PowerShell`, `HTTP`, ephemeral `Docker/Podman`, native `SFTP`, `SMTP`, `ZIP/TAR.GZ`), optional **Rust PGID / Job Object Runner**, outbound Remote Agents (`NATS JetStream` / `HTTPS-SSE`). |
| **Async Integration & Storage** | `cronforge.result.v1` Pull + ACK state machine, **Deuxfleurs Garage S3** (`SigV4`) log offload & Claim-Check artifacts, Transactional Outbox, State-Transition Rules, pluggable NATS / Kafka REST EventSinks. |
| **Security & Governance** | `AES-256-GCM` + `HKDF-SHA256` KMS, `scrypt` + `HttpOnly` sessions + double-layer CSRF, OIDC PKCE/JWKS SSO, TOTP MFA, scoped Bearer API keys, customizable RBAC Matrix, append-only `SHA-256` + Merkle Audit Log, encrypted backups. |
| **Observability & Quality** | Structured Pino logging, Prometheus `/metrics` (Bearer-protected), OpenTelemetry W3C `traceparent` OTLP tracing, comprehensive automated test suites (unit, integration, multi-replica split-brain, schedule/holiday policies, SFTP/SMTP sandbox connectors, chaos, load, Playwright E2E smoke, and security PoC regressions). |

---

## Technical & Backend Architecture

CronForge is designed as a **role-splittable distributed backend** (`CRONFORGE_ROLE=all|api|scheduler|worker`) so the same codebase scales seamlessly from a single-process edge host to a multi-replica High-Availability cluster.

```mermaid
flowchart TB
  subgraph Client["Control Plane UI & API Consumers"]
    UI["React 19 ERP Control Plane<br/>Operations · Governance · Security · Live SSE · DAG"]
    CLI["CI/CD & External Systems<br/>Scoped API Keys · OIDC SSO · Scalar OpenAPI 3.1"]
  end

  subgraph CP["Express Control Plane (server/platform.ts + server/routes/*)"]
    AUTH["AuthN / AuthZ Middleware<br/>scrypt · Sessions · Double-Layer CSRF · TOTP · RBAC · Rate Limiters"]
    API["Modular REST & SSE Routers<br/>Jobs · Runs · DAG · Vault · Agents · Security · Audit · System"]
    SCHED["HA Scheduler & DAG Engine<br/>Leader Lease · Holidays & Blackouts · Misfire · Concurrency · XCom · DLQ"]
  end

  subgraph Data["Persistence, Secrets & Object Offload"]
    DB[("Single-Dialect PostgreSQL 18<br/>PGlite 0.5.17 (Local) / PostgreSQL 18 HA (cf_app)")]
    KMS["Vault & Envelope KMS<br/>AES-256-GCM + HKDF-SHA256 Key Rotation"]
    S3[("Deuxfleurs Garage S3<br/>SigV4 Log & Claim-Check Artifact Offload")]
  end

  subgraph Execution["Execution Fabric"]
    LOCAL["Local Multi-Runtime Executor<br/>Shell · Node · Python · PowerShell · HTTP · Docker/Podman · Native SFTP/SMTP/Archive"]
    RUST["Native Rust Runner (rust-runner/)<br/>Unix PGID / Windows Job Objects"]
    BUS["Adaptive Agent Transport<br/>HTTPS SSE / NATS JetStream"]
    AGENTS["On-Prem / LAN Remote Agents<br/>mTLS Pinning · Ed25519 Signed Releases"]
  end

  subgraph Obs["Observability & Compliance"]
    PROM["Prometheus /metrics (Bearer Token)"]
    OTEL["OpenTelemetry OTLP"]
    AUDIT["SHA-256 Hash-Chained + Merkle Audit Log"]
  end

  UI --> AUTH
  CLI --> AUTH
  AUTH --> API
  API --> DB
  API --> KMS
  API --> S3
  API --> AUDIT
  SCHED --> DB
  SCHED --> LOCAL
  LOCAL --> RUST
  SCHED --> BUS
  BUS --> AGENTS
  API --> PROM
  SCHED --> OTEL
```

### Backend Architectural Pillars
1. **Modular Control Plane (`server/platform.ts`, `server/routes/*.ts`)**: Domain-isolated Express routers with strict Zod payload validation, centralized error handling, and programmatic bilingual OpenAPI 3.1 generation (`server/openapi.ts`).
2. **Single-Dialect PostgreSQL 18 Persistence (`server/db/*`)**: Unified Drizzle ORM schema and async repositories targeting embedded **PGlite 0.5.17** (PG `18.7`) for zero-config runs and **PostgreSQL 18** in HA, with advisory-locked SHA-256 migrations, least-privilege `cf_app` runtime role, and distributed leader-lease election. See `docs/adr/` for Architecture Decision Records.
3. **Deterministic Process Isolation (`rust-runner/`)**: Optional native **Rust** executor wrapping workloads in **Unix Process Groups (`setsid`/`PGID`)** or **Windows Job Objects** so timeouts and cancellations cleanly terminate entire grandchild process trees.
4. **High-Throughput Log & Queue Pipeline (`server/logBatcher.ts`, `server/jetstream.ts`, `server/garageStorage.ts`)**: Batched log ingestion (`RunLogBatcher`) eliminates DB write lock contention; **NATS JetStream** powers durable work queues and cross-pod SSE fan-out; **Deuxfleurs Garage S3** (`SigV4`) offloads historical logs, XCom payloads, and Claim-Check artifacts.

---

## Async Result Delivery, Claim-Check Artifacts & Pluggable Event Bus

CronForge is architected for **enterprise system-to-system integration** (ERP, microservices, BI pipelines) without forcing heavyweight messaging infrastructure on day one:

```mermaid
flowchart LR
  CLIENT["External Client / ERP<br/>POST /dispatch (Idempotency-Key)"] --> CP["CronForge Control Plane<br/>cronforge.result.v1 State Machine<br/>PENDING → READY → CONSUMED / EXPIRED"]
  CP --> S3[("Deuxfleurs Garage S3<br/>Claim-Check Artifacts<br/>Short-Lived SigV4 Pre-Signed URLs")]
  CP --> OUTBOX[("Transactional Outbox<br/>state_outbox_events")]
  OUTBOX --> RULES["State-Transition Rules<br/>TRIGGER_JOB · WEBHOOK_PUSH · AUDIT_NOTE"]
  OUTBOX --> SINK["Pluggable EventSink Layer"]
  SINK --> NATS["NATS JetStream<br/>Native HA Bus"]
  SINK --> KAFKA["Kafka / Redpanda Adapter<br/>Zero Hard Dependency (KAFKA_REST_PROXY_URL)"]
```

- **Versioned Result Contract (`cronforge.result.v1`) & Protected Pull State Machine**: External callers dispatch jobs idempotently (`Idempotency-Key`), pull secret-redacted structured results via `GET /api/v1/runs/{runId}/result` or by business `correlationId` (`202 PENDING`, `200 READY/CONSUMED/FAILED`, `410 EXPIRED`), and explicitly acknowledge intake via `POST /api/v1/runs/{runId}/result/ack`.
- **Controlled Claim-Check Artifact Retrieval (Deuxfleurs Garage S3)**: Instead of pushing heavy files through API callbacks or brokers, CronForge stores artifacts with SHA-256 checksums and TTLs in **Garage S3** (or path-guarded local storage) and issues **short-lived AWS SigV4 pre-signed GET URLs** (`?mode=presign`) or audited RBAC-gated downloads — never exposing S3 credentials to consumers.
- **Transactional Outbox & Reactive State-Transition Rules**: Every lifecycle event (`result.ready`, `result.consumed`, `run.failed`, `artifact.stored`) is written atomically to `state_outbox_events` and evaluated against declarative rules (`/api/v1/events/rules`) to automatically chain cleanup jobs (`TRIGGER_JOB`), signed webhooks (`WEBHOOK_PUSH`), or compliance records (`AUDIT_NOTE`).
- **Pluggable Event Bus — NATS Native, Kafka/Redpanda Ready with Zero Lock-In**: Runs natively on **NATS JetStream** for ultra-lean HA deployments while providing a built-in, zero-hard-dependency **`KafkaRestEventSink`** (`KAFKA_REST_PROXY_URL` for Confluent REST Proxy / Redpanda Pandaproxy) backed by the Transactional Outbox. See the full bilingual guide in `docs-site/docs/en/architecture/async-events-and-results.md`.

### Security & Defense-in-Depth

| Domain | Implementation |
|---|---|
| **Secrets & KMS** | Envelope encryption (`AES-256-GCM`) with HKDF-SHA256 versioned keys, atomic zero-downtime key rotation, and domain-separated HKDF subkeys for async callback signatures. |
| **AuthN, RBAC & CSRF** | `scrypt` password hashing, `HttpOnly`/`SameSite=Lax` sessions, double-layer CSRF (`X-CSRF-Token` + `X-Requested-With`), TOTP MFA, OIDC PKCE/JWKS SSO, scoped API keys, and customizable RBAC Roles Matrix. |
| **SSRF & Egress Isolation** | DNS + IPv4/IPv6 guard blocking loopback, RFC1918, NAT64, IPv4-mapped IPv6 (`::ffff:a9fe:a9fe`), and cloud metadata endpoints (`169.254.169.254`, `fd00:ec2::254`, `100.100.100.200`), manual redirect rejection, and cross-origin credential stripping. |
| **Filesystem Isolation** | Allowlisted host-to-container mounts validated via `fs.realpathSync` to defeat symlink escapes targeting `/etc`, `/root`, `/proc`, or container sockets. |
| **Tamper-Evident Audit** | Immutable SHA-256 hash-chained Audit Log + Merkle-batch anchoring, encrypted point-in-time snapshots with SHA-256 checksums, and recursive secret redaction across logs, XCom, and connector diagnostics. |
| **Operational Hardening** | Dedicated Bearer token protection for `/metrics`, optional auth gating on `/api/docs`, sliding-window rate limiters on auth/API/agent enrollment, and React `ErrorBoundary` + global `401` session guard. |

### Verified Benchmarks & Automated Test Suite

The test suite (`npm test`) executes automated unit, integration, multi-replica split-brain, PostgreSQL role enforcement, schedule-policy, native-connector sandbox, async-outbox, chaos, load, and security PoC regression tests, paired with Playwright E2E smoke tests (`npm run test:e2e`):
- **Multi-Replica & Role Verification**: Proves that two API replicas and a Scheduler process share PostgreSQL 18 state with zero split-brain (`tests/problem3-split-brain.test.ts`), and that `cf_app` cannot modify or delete `audit_logs` (`tests/db-foundations.test.ts`).
- **Schedule Governance & Native Connectors**: Verifies dynamic holiday calendars (including Easter Monday / Pasquetta), blackout windows, `SKIP`/`RUN_ONCE`/`CATCH_UP` misfire handling, and end-to-end live `SFTP`, `SMTP`, and `ZIP/TAR.GZ` connector runs.
- **Chaos & HA Recovery**: Validates leader election failover, crashed Remote Agent lease watchdog recovery, and concurrent `FORBID_OVERLAP` lock contention.
- **Security PoC Regressions** (`tests/security-audit-regression.test.ts`): Proves IPv4-mapped IPv6 SSRF blocking, symlink mount escape rejection, Garage S3 `302` redirect blocking, `secrets:read` gating & redaction in connector tests, HKDF callback signing isolation, constant-time CSRF checks, and agent enrollment brute-force rate limiting.

---

## Documentation & Interactive API Reference

CronForge ships with a **bilingual Documentation portal (`docs-site/`, English default + Italian `/it/`)** and a **bilingual (`EN` / `IT`) Scalar OpenAPI 3.1 interactive API explorer** with verifiable live test examples (health check, 1-click demo-login, execution history/timestamps/exit codes, logs, cron preview, and Prometheus metrics):

- **Live Bilingual API Reference (Running Instance)**: `http://localhost:3000/api/docs` (switch `EN` / `IT` in header, test live calls with `POST /api/v1/auth/demo-login`, inspect `GET /api/v1/runs`, `GET /api/v1/runs/{runId}/logs`, and `GET /metrics`).
- **Live Bilingual Documentation (Running Instance)**: `http://localhost:3000/docs/` (EN) & `http://localhost:3000/docs/it/` (IT).
- **Automated GitHub Pages Deployment**: Every push to `main` triggers `.github/workflows/docs-pages.yml`, running `npm run docs:sync` + `npm run docs:build` (EN + IT + Scalar).
  - **Auto-Generated from Codebase (`npm run docs:sync`)**: Bilingual OpenAPI 3.1 specs (`EN`/`IT`) + static Scalar HTML, complete Express route inventory, `.env.example` variable reference, RBAC Roles & Permissions Matrix, PostgreSQL 18 Drizzle migrations & Zod domain models, and Prometheus metrics.
  - **Hand-Curated Guides & ADRs (EN + IT)**: Executive Overview, System & Backend Architecture, Async Results & Event Bus, Enterprise Security, Deployment & Operations, and Architecture Decision Records (`docs/adr/`).

```bash
npm run docs:sync   # Extract bilingual OpenAPI 3.1, routes, env vars, RBAC, DB schema & metrics
npm run docs:dev    # Preview documentation locally with live reload
npm run docs:build  # Build static bilingual documentation (EN + IT + Scalar) into docs-site/site/
```

> **GitHub Pages setup**: Enable **Settings → Pages → Source: GitHub Actions** to publish the bilingual documentation portal automatically on every push to `main`.

---

## Quick Start (Local Development)

### Prerequisites
- **Node.js 26 LTS** and **npm 10+**
- *(Optional)* **Docker** if running the local SFTP/Email test sandbox (`dev-tools`) or the High-Availability cluster
- *(Optional)* **Rust toolchain** if compiling the native `rust-runner` binary

### Run Locally
```bash
git clone https://github.com/salvo8519/cronforge.git
cd cronforge
cp .env.example .env
npm install
npm run dev
```

Open:
- Control Plane UI: `http://localhost:3000`
- Live Bilingual API Reference (Scalar): `http://localhost:3000/api/docs` (or `/api/docs?lang=it`)
- Local Documentation (after `npm run docs:build`): `http://localhost:3000/docs/` (or `/docs/it/`)

### Optional Local Connector Sandbox (Mailpit + SFTPGo)
To test native **Email (SMTP)** and **SFTP** jobs safely in local or staging environments without touching external servers:
```bash
# Set DEV_MAILPIT_USER/PASS and DEV_SFTPGO_ADMIN_USER/PASS in .env first
docker compose -f docker-compose.dev-tools.yml up -d
```
Both services bind strictly to `127.0.0.1` (loopback-only) and disable plaintext FTP.

---

## Production & High-Scale Deployment

### Standalone Hardened Build
```bash
export NODE_ENV=production
export CRONFORGE_MASTER_KEY="$(openssl rand -hex 32)"
export CRONFORGE_INITIAL_ADMIN_PASSWORD="<strong-random-password>"
export ALLOW_DEMO_LOGIN=false
export STRICT_FRAME_OPTIONS=true

npm ci
npm run build
npm start
```

### High-Scale HA Cluster (`PostgreSQL 18` + `Caddy` + `NATS JetStream` + `Garage S3`)
```bash
export CRONFORGE_MASTER_KEY="$(openssl rand -hex 32)"
export POSTGRES_PASSWORD="$(openssl rand -base64 24)"
export POSTGRES_APP_PASSWORD="$(openssl rand -base64 24)"
# Replace placeholder tokens in garage.toml before starting
docker compose -f docker-compose.highscale.yml up -d --build
```
The HA stack automatically runs the one-shot `cronforge-migrate` job as schema owner before starting two stateless `cronforge-api` replicas (behind the `caddy:2-alpine` reverse proxy on port `3000`) and `cronforge-scheduler` using the least-privilege `cf_app` role.

---

## Project Structure

```text
├── server.ts                    # Express + Vite dev/prod entrypoint + /docs static mount
├── server/
│   ├── platform.ts              # Control-plane bootstrap, auth/CSRF & middleware
│   ├── db/                      # Drizzle PG 18 schema, SQL migrations, advisory-locked migrator & repositories
│   ├── routes/                  # Modular API routers (jobs/runs, security, agents, DAG, secrets)
│   ├── openapi.ts               # Bilingual OpenAPI 3.1 spec + Dark Enterprise Scalar UI
│   ├── security.ts              # SSRF IPv4/IPv6 guards, symlink mount validation, rate limiters
│   ├── executor.ts              # Multi-runtime job execution, timeouts & redirect hardening
│   ├── nativeConnectors.ts      # Native SFTP, SMTP Email & ZIP/TAR.GZ Archive connectors
│   ├── resultDelivery.ts        # cronforge.result.v1, Claim-Check artifacts, Outbox, Rules & NATS/Kafka EventSinks
│   ├── garageStorage.ts         # Deuxfleurs Garage S3 SigV4 offload, hydration & pre-signed artifact URLs
│   └── jetstream.ts             # NATS JetStream durable dispatch, state events & cross-pod SSE fan-out
├── shared/types.ts              # Canonical domain contracts shared between server and UI
├── src/
│   ├── App.tsx                  # ERP Control-plane shell (Operations / Governance / Security)
│   ├── pages/                   # Dashboard, Jobs, Schedule, Runs, Failures, Vault, Roles, Security, Audit
│   ├── hooks/                   # Reusable async & paginated query hooks
│   └── components/              # Modular governance, security, schedules, logs & UI primitives
├── docker/                      # PostgreSQL 18 least-privilege role bootstrap & Caddy HA reverse proxy
├── docs/adr/                    # Architecture Decision Records (ADR-0001 through ADR-0003)
├── docs-site/                   # Bilingual (EN/IT) Documentation portal + static Scalar explorer
├── scripts/
│   ├── check-architecture.mjs   # Strict PostgreSQL-only & layering guardrail checker
│   ├── sync-docs.ts             # Single-maintainer codebase-to-Markdown & OpenAPI sync engine
│   └── build-docs.mjs           # Bilingual documentation build & serve wrapper
├── agent/                       # Standalone Remote Agent daemon for on-prem/LAN fleets
├── rust-runner/                 # Native Rust process-group runner (Unix PGID / Win Job Objects)
├── installer/                   # Windows (.exe), macOS (.pkg), Linux (.deb/.tar.gz) packagers
├── tests/                       # Automated unit, multi-replica HA, connector, schedule, chaos, load, E2E & security tests
├── Makefile                     # Single-maintainer shortcuts (make dev, make prod, make check, make migrate)
└── .github/workflows/           # CI (incl. PostgreSQL 18 service), Multi-OS Releases & Docs Pages
```

## Commands

```bash
npm run dev         # Start local dev server with embedded PGlite (PG 18.7) — or: make dev
npm run db:migrate  # Run advisory-locked PostgreSQL 18 migrations — or: make migrate
npm run lint        # Strict TypeScript typecheck + architecture guardrails (--strict-pg)
npm test            # Run all unit, integration, split-brain HA, connector, chaos, load & security tests
npm run test:e2e    # Run Playwright browser E2E smoke tests
npm run build       # Production frontend bundle (Vite) — or: make prod
npm run docs:sync   # Sync bilingual OpenAPI 3.1 + auto-generated reference docs from source
npm run docs:build  # Build bilingual static documentation portal (EN + IT + Scalar)
```

## Security, Contributing & License

- **Security Policy & Production Checklist**: [SECURITY.md](./SECURITY.md)
- **Contributing & Contributor License Agreement (CLA)**: [CONTRIBUTING.md](./CONTRIBUTING.md)
- **License**: [Apache License 2.0](./LICENSE) — see [NOTICE](./NOTICE) for attribution and trademark boundaries.

---

<sub>Documentation portal powered by <a href="https://zensical.org/">Zensical</a> · Interactive API reference powered by <a href="https://scalar.com/">Scalar</a>.</sub>
