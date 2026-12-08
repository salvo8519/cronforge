---
title: CronForge
hide:
  - toc
---

<div class="cf-hero" markdown>

<img src="assets/logo.svg" alt="CronForge" class="cf-hero-logo" />

<h1 class="cf-hero-title">CronForge</h1>

<p class="cf-hero-subtitle">Enterprise automation &amp; job orchestration.</p>

<p class="cf-hero-lead">From recurring ERP scripts to hybrid cloud and on-prem workflows — on your own infrastructure.</p>

<p class="cf-hero-desc">CronForge brings every recurring business and IT automation into one self-hosted control plane. Holiday-aware schedules, visual workflows, real-time logs, an AES-256-GCM secrets vault, granular RBAC, and a tamper-evident audit trail — built to start on one host and scale to a high-availability cluster.</p>

<div class="cf-hero-actions">
  <a href="operations/deployment-and-scaling/" class="cf-btn cf-btn-primary">Get started</a>
  <a href="api-reference/" class="cf-btn cf-btn-secondary">API Reference</a>
</div>

<div class="cf-hero-cmd" markdown>
```bash
git clone https://github.com/salvo8519/cronforge.git && cd cronforge && npm install && npm run dev
```
</div>

</div>

---

## Executive Summary & Value Proposition

Every company relies on recurring operational processes: exporting daily data from an ERP, exchanging orders and invoices via SFTP with banks or suppliers, emailing scheduled management reports, archiving documents, synchronizing databases, or running overnight system checks. When these tasks live scattered across undocumented servers, manual scripts, or disconnected cloud tools, silent failures go unnoticed until a customer or manager notices, credentials end up copied in plain text, and compliance audits become painful.

**CronForge** brings all recurring business and IT automations into **a single, self-hosted control plane** organized like an enterprise ERP (**Operations**, **Governance**, and **Security**). Teams can deploy ready-to-use business automation templates covering ~80% of common corporate workflows, schedule around real holiday calendars and blackout windows, monitor runs live, recover failures in one click, protect credentials in an encrypted Vault, and prove compliance through a tamper-evident Audit Log — with complete data sovereignty and zero per-execution SaaS fees.

### What CronForge Lets You Do

- **Standardize Recurring Processes**: Manage scripts, HTTP integrations, container jobs, and native file/SFTP/email tasks from one governed catalog with version history and one-click rollback.
- **Schedule Around Real Business Calendars**: Use a visual schedule builder or standard cron rules, skip national holidays (`IT`, `EU`, `US`) and custom blackout windows, and define automatic recovery rules (`SKIP`, `RUN_ONCE`, `CATCH_UP`) after downtime.
- **Chain Multi-Step Business Workflows**: Connect dependent tasks visually (e.g., *ERP Export → Archive → SFTP Upload → Confirmation Email*) with automatic data handoff and automatic secret masking.
- **Monitor Live & Recover Fast**: Stream live logs in real time, receive signed webhook alerts, and replay failed executions individually or in bulk from the Failure Queue.
- **Govern Access & Prove Compliance**: Store secrets in an encrypted Vault (`***REDACTED***` in all logs), configure fine-grained access in a Role & Responsibility Matrix, and verify every action in a cryptographically sealed Audit Log.

### Business Impact by Problem Area

| Operational Challenge | How CronForge Solves It |
|---|---|
| **Shadow Scripts & Silent Failures** | Centralized control plane with real-time log streaming, versioned definitions, Failure Queue (DLQ) replay, and signed webhook alerting. |
| **Hybrid Cloud & Isolated Corporate LANs** | Outbound-only **Remote Agents** connect private branch offices, NAS storage, and factories without opening inbound firewall ports. |
| **Security & Compliance Audits** | Built-in **AES-256-GCM Vault** with zero-downtime key rotation, customizable **RBAC Roles Matrix**, **OIDC SSO / TOTP MFA**, and tamper-evident **SHA-256 + Merkle Audit Logs**. |
| **Scaling & SaaS Cost Lock-In** | Starts zero-config on a single host (**SQLite WAL**) and scales seamlessly to a multi-node **PostgreSQL 16 HA + NATS JetStream + Garage S3** cluster under **Apache License 2.0**. |
| **Fragile Shell Glue & Orphan Processes** | Native zero-shell connectors (**SFTP**, **SMTP**, **ZIP/TAR.GZ**) plus an optional native **Rust Runner** guarantee clean process-tree termination on timeout. |

## Product Showcase

### Interactive Platform Tour

<p align="center">
  <img src="assets/cronforge-demo.gif" alt="CronForge — Interactive Platform Tour" class="cf-banner" />
  <br />
  <em>End-to-end walkthrough of the CronForge ERP control plane: Dashboard, Jobs, Schedule, Live Logs, RBAC Roles, Cluster HA, and Audit verification.</em>
</p>

### Main Screen — Dashboard

<p align="center">
  <img src="assets/screen-dashboard.png" alt="CronForge Main Dashboard" class="cf-banner" />
  <br />
  <em><strong>Dashboard</strong> — Live 24h KPIs, upcoming schedules, recent execution sparkline, and the collapsible three-pillar ERP sidebar (<strong>Operations</strong>, <strong>Governance</strong>, <strong>Security</strong>).</em>
</p>

### Key Modules at a Glance

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/screen-jobs.png" alt="Jobs Catalog" />
      <br /><br />
      <strong>1. Jobs — Automation Catalog &amp; Connectors</strong><br />
      Unified catalog of Bash, Python, Node.js, PowerShell, HTTP, container, and native <code>SFTP</code>/<code>Email</code>/<code>Archive</code> jobs with version history and visual DAG workflows.
    </td>
    <td width="50%" valign="top">
      <img src="assets/screen-schedule.png" alt="Guided Schedule Builder" />
      <br /><br />
      <strong>2. Schedule — Holidays &amp; Blackout Windows</strong><br />
      Guided schedule builder and cron tester supporting national holiday calendars (<code>IT</code>, <code>EU</code>, <code>US</code>), custom blackout windows, misfire policies, and live next-run previews.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/screen-runs.png" alt="Runs & Live Log Drawer" />
      <br /><br />
      <strong>3. Runs — Live Logs &amp; Traceability</strong><br />
      Full execution history paired with a real-time SSE log drawer, OpenTelemetry trace IDs, instant re-run, and downloadable <code>.txt</code> transcripts.
    </td>
    <td width="50%" valign="top">
      <img src="assets/screen-roles.png" alt="RBAC Roles Matrix" />
      <br /><br />
      <strong>4. Roles — RBAC Responsibility Matrix</strong><br />
      Fine-grained access governance allowing teams to create custom roles and toggle permissions cleanly across every operational and security module.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/screen-secrets.png" alt="Encrypted Secrets Vault" />
      <br /><br />
      <strong>5. Secrets — Encrypted AES-256-GCM Vault</strong><br />
      Centralized credentials store with versioned KMS encryption and automatic <code>***REDACTED***</code> log masking to prevent accidental secret leaks.
    </td>
    <td width="50%" valign="top">
      <img src="assets/screen-audit.png" alt="Tamper-Evident Audit Log" />
      <br /><br />
      <strong>6. Audit — Cryptographic Activity Ledger</strong><br />
      Tamper-evident <code>SHA-256</code> hash-chained audit trail sealed with periodic Merkle batches and one-click integrity verification.
    </td>
  </tr>
</table>

## Why It Matters Architecturally

CronForge is designed from the ground up as a **production-grade distributed platform**, not a lightweight cron wrapper:

- **Elastic Role-Split Architecture**: The exact same TypeScript codebase runs as a zero-config single-host appliance or splits across horizontally scalable roles (`api`, `scheduler`, `worker`) coordinated by PostgreSQL leader leases and NATS JetStream queues.
- **Defense-in-Depth Security**: Combines envelope encryption (`AES-256-GCM` + `HKDF-SHA256` rotation), asymmetric **Ed25519-signed** agent releases, Mutual TLS (`mTLS`), dual-stack IPv4/IPv6 SSRF protection, `realpath` symlink mount confinement, and Merkle-anchored audit logging.
- **Enterprise System-to-System Integration**: Supports idempotent async dispatch (`Idempotency-Key`), a versioned result state machine (`cronforge.result.v1` Pull + ACK), S3 **Claim-Check** pre-signed artifact retrieval, a **Transactional Outbox**, and pluggable **NATS JetStream** or **Kafka / Redpanda** event sinks with zero hard vendor lock-in.

## Technical Summary

<div class="cf-kpi-grid">
  <div class="cf-kpi-card">
    <div class="cf-kpi-value">3,000+ / min</div>
    <div class="cf-kpi-label">Sustained dispatch throughput (&lt;100ms P50)</div>
  </div>
  <div class="cf-kpi-card">
    <div class="cf-kpi-value">SQLite → PG 16</div>
    <div class="cf-kpi-label">Zero-config single host to HA cluster</div>
  </div>
  <div class="cf-kpi-card">
    <div class="cf-kpi-value">AES-256-GCM</div>
    <div class="cf-kpi-label">Envelope Vault + HKDF-SHA256 KMS rotation</div>
  </div>
  <div class="cf-kpi-card">
    <div class="cf-kpi-value">51 / 51 Tests</div>
    <div class="cf-kpi-label">Unit, connectors, chaos, load &amp; security PoCs</div>
  </div>
</div>

- **Stack**: TypeScript (strict), React 19 + Tailwind CSS 4 (ERP-style bilingual UI), Node.js 26 LTS + Express 5, optional Rust PGID / Job Object Runner.
- **Storage & Scale**: SQLite WAL (default) / PostgreSQL 16 HA, NATS JetStream, Deuxfleurs Garage S3 (`SigV4`), Kafka/Redpanda REST adapter.
- **APIs & Observability**: Bilingual **OpenAPI 3.1** + interactive **Scalar** explorer (`/api/docs`), Prometheus `/metrics`, OpenTelemetry W3C OTLP tracing.
- **Quality & Verification**: 51/51 automated tests covering schedule holiday/misfire rules, live SFTP/SMTP/Archive connector sandboxes, HA failover chaos tests, high-throughput benchmarks, and security PoC regressions.

## Documentation Map

This documentation separates **curated guides** from **auto-generated technical references** kept synchronized directly from the codebase via `npm run docs:sync`:

- **Curated Guides (EN + IT)**:
  - [System & Backend Architecture](architecture/system-and-backend.md)
  - [Async Results (`cronforge.result.v1`), Claim-Check Artifacts & Event Bus (NATS / Kafka-Ready)](architecture/async-events-and-results.md)
  - [Enterprise Security & Defense-in-Depth](security/enterprise-security.md)
  - [Deployment, Scaling & Operations](operations/deployment-and-scaling.md)
- **Auto-Generated Reference (Synced from Source)**:
  - [Interactive API Reference (Scalar)](api-reference.md)
  - [REST API Route Inventory](generated/api-routes.md)
  - [Environment Variables](generated/environment-variables.md)
  - [RBAC Roles & Permissions Matrix](generated/rbac-matrix.md)
  - [Schema Migrations & Zod Models](generated/migrations-and-models.md)
  - [Prometheus Metrics & Observability](generated/prometheus-metrics.md)
