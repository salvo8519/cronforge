---
title: CronForge
hide:
  - navigation
  - toc
---

<div class="cf-hero" markdown>

![CronForge](assets/logo.svg){ width="96" }

# CronForge

<p class="cf-tagline">Enterprise automation &amp; job orchestration.</p>

<p class="cf-promise">From recurring ERP scripts to hybrid cloud and on-prem workflows — on your own infrastructure.</p>

CronForge brings every recurring business and IT automation into one self-hosted control plane. Holiday-aware schedules, visual workflows, real-time logs, an AES-256-GCM secrets vault, granular RBAC, and a tamper-evident audit trail — built to start on one host and scale to a high-availability cluster.

[Get started](operations/deployment-and-scaling.md){ .md-button .md-button--primary }
[API Reference](api-reference.md){ .md-button }

</div>

```bash
git clone https://github.com/salvo8519/cronforge.git && cd cronforge && npm install && npm run dev
```

Every company relies on recurring operational processes: exporting daily data from an ERP, exchanging orders and invoices via SFTP with banks or suppliers, emailing scheduled management reports, archiving documents, synchronizing databases, or running overnight system checks. When these tasks live scattered across undocumented servers, manual scripts, or disconnected cloud tools, silent failures go unnoticed until a customer or manager notices, credentials end up copied in plain text, and compliance audits become painful.

**CronForge** brings all recurring business and IT automations into **a single, self-hosted control plane** organized like an enterprise ERP (**Operations**, **Governance**, and **Security**). Teams can deploy ready-to-use business automation templates covering ~80% of common corporate workflows, schedule around real holiday calendars and blackout windows, monitor runs live, recover failures in one click, protect credentials in an encrypted Vault, and prove compliance through a tamper-evident Audit Log — with complete data sovereignty and zero per-execution SaaS fees.

### What CronForge Lets You Do

<div class="grid cards cf-features" markdown>

-   __Standardize Recurring Processes__

    ---

    Manage scripts, HTTP integrations, container jobs, and native file/SFTP/email tasks from one governed catalog with version history and one-click rollback.

-   __Schedule Around Real Business Calendars__

    ---

    Use a visual schedule builder or standard cron rules, skip national holidays (`IT`, `EU`, `US`) and custom blackout windows, and define automatic recovery rules (`SKIP`, `RUN_ONCE`, `CATCH_UP`) after downtime.

-   __Chain Multi-Step Business Workflows__

    ---

    Connect dependent tasks visually (e.g., *ERP Export → Archive → SFTP Upload → Confirmation Email*) with automatic data handoff and automatic secret masking.

-   __Monitor Live & Recover Fast__

    ---

    Stream live logs in real time, receive signed webhook alerts, and replay failed executions individually or in bulk from the Failure Queue.

-   __Govern Access & Prove Compliance__

    ---

    Store secrets in an encrypted Vault (`***REDACTED***` in all logs), configure fine-grained access in a Role & Responsibility Matrix, and verify every action in a cryptographically sealed Audit Log.

</div>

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

![CronForge — Interactive Platform Tour](assets/cronforge-demo.gif)

*End-to-end walkthrough of the CronForge ERP control plane: Dashboard, Jobs, Schedule, Live Logs, RBAC Roles, Cluster HA, and Audit verification.*

### Main Screen — Dashboard

![CronForge Main Dashboard](assets/screen-dashboard.png)

<p><em><strong>Dashboard</strong> — Live 24h KPIs, upcoming schedules, recent execution sparkline, and the collapsible three-pillar ERP sidebar (<strong>Operations</strong>, <strong>Governance</strong>, <strong>Security</strong>).</em></p>

### Key Modules at a Glance

<div class="grid cards cf-features" markdown>

-   ![Jobs Catalog](assets/screen-jobs.png)

    __1. Jobs — Automation Catalog & Connectors__

    Unified catalog of Bash, Python, Node.js, PowerShell, HTTP, container, and native `SFTP`/`Email`/`Archive` jobs with version history and visual DAG workflows.

-   ![Guided Schedule Builder](assets/screen-schedule.png)

    __2. Schedule — Holidays & Blackout Windows__

    Guided schedule builder and cron tester supporting national holiday calendars (`IT`, `EU`, `US`), custom blackout windows, misfire policies, and live next-run previews.

-   ![Runs & Live Log Drawer](assets/screen-runs.png)

    __3. Runs — Live Logs & Traceability__

    Full execution history paired with a real-time SSE log drawer, OpenTelemetry trace IDs, instant re-run, and downloadable `.txt` transcripts.

-   ![RBAC Roles Matrix](assets/screen-roles.png)

    __4. Roles — RBAC Responsibility Matrix__

    Fine-grained access governance allowing teams to create custom roles and toggle permissions cleanly across every operational and security module.

-   ![Encrypted Secrets Vault](assets/screen-secrets.png)

    __5. Secrets — Encrypted AES-256-GCM Vault__

    Centralized credentials store with versioned KMS encryption and automatic `***REDACTED***` log masking to prevent accidental secret leaks.

-   ![Tamper-Evident Audit Log](assets/screen-audit.png)

    __6. Audit — Cryptographic Activity Ledger__

    Tamper-evident `SHA-256` hash-chained audit trail sealed with periodic Merkle batches and one-click integrity verification.

</div>

## Why It Matters Architecturally

CronForge is designed from the ground up as a **production-grade distributed platform**, not a lightweight cron wrapper:

- **Elastic Role-Split Architecture**: The exact same TypeScript codebase runs as a zero-config single-host appliance or splits across horizontally scalable roles (`api`, `scheduler`, `worker`) coordinated by PostgreSQL leader leases and NATS JetStream queues.
- **Defense-in-Depth Security**: Combines envelope encryption (`AES-256-GCM` + `HKDF-SHA256` rotation), asymmetric **Ed25519-signed** agent releases, Mutual TLS (`mTLS`), dual-stack IPv4/IPv6 SSRF protection, `realpath` symlink mount confinement, and Merkle-anchored audit logging.
- **Enterprise System-to-System Integration**: Supports idempotent async dispatch (`Idempotency-Key`), a versioned result state machine (`cronforge.result.v1` Pull + ACK), S3 **Claim-Check** pre-signed artifact retrieval, a **Transactional Outbox**, and pluggable **NATS JetStream** or **Kafka / Redpanda** event sinks with zero hard vendor lock-in.
