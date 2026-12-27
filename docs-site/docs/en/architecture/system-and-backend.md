# System & Backend Architecture Deep-Dive

CronForge is engineered as a **modular, role-splittable distributed control plane**. The exact same TypeScript codebase runs both as an all-in-one single-host appliance (`CRONFORGE_ROLE=all`) and as horizontally scaled microservices (`api`, `scheduler`, `worker`).

## High-Level Topology

```mermaid
flowchart TB
  subgraph Client["Control Plane UI & API Consumers"]
    UI["React 19 + Tailwind CSS 4<br/>DAG Canvas · Live SSE · RBAC Matrix"]
    CLI["CI/CD & External Integrations<br/>Scoped API Keys · OIDC SSO · Scalar OpenAPI 3.1"]
  end

  subgraph CP["Express Control Plane (server/platform.ts + server/routes/*)"]
    AUTH["AuthN / AuthZ Middleware<br/>Sessions · CSRF · TOTP MFA · RBAC · Rate Limiters"]
    API["Modular REST & SSE Routers<br/>Jobs · Runs · DAG · Vault · Agents · Security · Audit"]
    SCHED["HA Scheduler & DAG Engine<br/>Leader Lease · Concurrency Locks · XCom · DLQ"]
  end

  subgraph Data["Persistence, Secrets & Storage"]
    DB[("Single-Dialect PostgreSQL 18<br/>PGlite 0.5.17 (Local) / PostgreSQL 18 HA (cf_app)")]
    KMS["Vault & Envelope KMS<br/>AES-256-GCM + HKDF-SHA256 Key Rotation"]
    S3[("Deuxfleurs Garage S3<br/>SigV4 Log & XCom Offload")]
  end

  subgraph Execution["Execution Fabric"]
    LOCAL["Local Executor<br/>Shell · Node · Python · HTTP · Docker/Podman · Native SFTP/SMTP/Archive"]
    RUST["Native Rust Runner (rust-runner/)<br/>Unix PGID / Windows Job Objects"]
    BUS["Adaptive Agent Transport<br/>HTTPS SSE / NATS JetStream"]
    AGENTS["On-Prem / LAN Remote Agents<br/>mTLS Fingerprint Pinning · Ed25519 Signed Releases"]
  end

  subgraph Obs["Observability & Compliance"]
    PROM["Prometheus /metrics (Bearer Protected)"]
    OTEL["OpenTelemetry OTLP Tracing"]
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

## Control-Plane Modularization

| Subsystem | Location | Responsibility |
|---|---|---|
| **Control-Plane Bootstrap** | `server/platform.ts` | Role-aware startup (`api`, `scheduler`, `worker`, `all`), security headers, session/CSRF enforcement, graceful shutdown, and modular router mounting. |
| **Domain Routers** | `server/routes/*.ts` | Dedicated routers for Jobs & Runs, DAG & XCom, Vault & KMS, Remote Agents, Security/Audit/Backup, High-Scale HA, and Observability. |
| **Single-Dialect Storage** | `server/db/schema/*`, `server/db/migrations/*`, `server/db/repositories/*` | Unified Drizzle ORM (`pg-core`) data layer targeting embedded **PGlite 0.5.17** (PG 18.7) locally and **PostgreSQL 18** in HA, with advisory-locked SHA-256 migrations and least-privilege `cf_app` runtime role. |
| **Execution Engine** | `server/executor.ts`, `server/nativeConnectors.ts` | Multi-runtime runner, concurrency policies (`FORBID_OVERLAP`, `ALLOW`, `REPLACE`), timeout enforcement, redirect hardening, and zero-shell native connectors (`SFTP`, `SMTP`, `ZIP/TAR.GZ`). |
| **High-Scale Offload & Bus** | `server/jetstream.ts`, `server/garageStorage.ts`, `server/logBatcher.ts` | Durable NATS JetStream job dispatch and cross-pod SSE fan-out, SigV4 S3 log/XCom offload to Deuxfleurs Garage, and batched log ingestion (`RunLogBatcher`). |
| **Bilingual OpenAPI & Scalar** | `server/openapi.ts` | Programmatic bilingual (`EN`/`IT`) OpenAPI 3.1 builder and Dark Enterprise Scalar renderer served live at `/api/docs` and exported statically into the documentation portal. |

## Execution & DAG Orchestration Lifecycle

```mermaid
sequenceDiagram
  participant S as HA Scheduler (Leader)
  participant DB as PostgreSQL 18 (PGlite / Server)
  participant B as Local Executor / NATS JetStream
  participant W as Worker / Remote Agent (Rust Runner)
  participant L as RunLogBatcher & Garage S3

  S->>DB: Acquire HA Leader Lease + Evaluate Cron & DAG Upstream Conditions
  S->>DB: Create Run (status: QUEUED) + Resolve Scoped Vault Secrets & XCom Inputs
  S->>B: Dispatch Execution Envelope (HKDF Callback Token + Timeout)
  B->>W: Claim Lease & Spawn Process Group (Unix PGID / Win Job Object)
  W-->>L: Stream stdout/stderr Chunks + Emit Typed XCom Payloads
  L->>DB: Batched Flush (Zero Dropped Lines) + Optional Garage S3 Offload
  W->>DB: Finalize Run Status (SUCCESS / FAILED / TIMEOUT)
  alt Downstream DAG Dependents Exist
    S->>DB: Trigger Downstream Nodes (on_success / on_failure / always)
  else Exhausted Retries
    S->>DB: Enqueue Dead Letter Queue (DLQ) + Dispatch Alert Webhooks
  end
```

### Native Rust Process-Group Runner (`rust-runner/`)
Standard Node.js `child_process.kill()` frequently leaves orphaned grandchild processes behind when shell scripts spawn background daemons or sub-interpreters. CronForge ships an optional native Rust binary (`rust-runner/`) that executes workloads inside isolated **Unix Process Groups (`setsid`/`PGID`)** or **Windows Job Objects**, guaranteeing deterministic whole-tree termination on timeout or manual cancellation.

## Verified Engineering Benchmarks

The automated test suite (`npm test` plus `npm run test:e2e`) validates key non-functional guarantees:

- **Zero Split-Brain Multi-Replica HA**: Proves that separate API and Scheduler instances share jobs, sessions, KMS keys, leader leases, and audit logs cleanly over PostgreSQL 18.
- **Zero-Loss Log Ingestion**: `RunLogBatcher` absorbs bursty multi-worker stdout/stderr streams without database lock contention or dropped lines.
- **HA Failover & Crash Recovery**: Automated chaos tests confirm PostgreSQL 18 leader election failover, Remote Agent lease expiration recovery when a worker crashes mid-run, and strict `FORBID_OVERLAP` burst locking.

## Related Auto-Generated References

- [Interactive API Reference (Scalar)](../api-reference.md)
- [REST API Route Inventory](../generated/api-routes.md)
- [Schema Migrations & Zod Models](../generated/migrations-and-models.md)
- [Prometheus Metrics & Observability](../generated/prometheus-metrics.md)

## Technical Summary

| Figure | What it means |
| --- | --- |
| 3,000+ / min | Sustained dispatch throughput (<100ms P50) |
| SQLite → PG 16 | Zero-config single host to HA cluster |
| AES-256-GCM | Envelope Vault + HKDF-SHA256 KMS rotation |
| 51 / 51 Tests | Unit, connectors, chaos, load & security PoCs |

- **Stack**: TypeScript (strict), React 19 + Tailwind CSS 4 (ERP-style bilingual UI), Node.js 26 LTS + Express 5, optional Rust PGID / Job Object Runner.
- **Storage & Scale**: SQLite WAL (default) / PostgreSQL 16 HA, NATS JetStream, Deuxfleurs Garage S3 (`SigV4`), Kafka/Redpanda REST adapter.
- **APIs & Observability**: Bilingual **OpenAPI 3.1** + interactive **Scalar** explorer (`/api/docs`), Prometheus `/metrics`, OpenTelemetry W3C OTLP tracing.
- **Quality & Verification**: 51/51 automated tests covering schedule holiday/misfire rules, live SFTP/SMTP/Archive connector sandboxes, HA failover chaos tests, high-throughput benchmarks, and security PoC regressions.
