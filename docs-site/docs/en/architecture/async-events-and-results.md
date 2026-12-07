# Async Result Delivery, Claim-Check Artifacts & Event Bus Architecture

CronForge treats asynchronous automation as a **first-class, auditable integration contract** rather than fire-and-forget shell execution. External systems (ERPs, microservices, CI pipelines, and BI workflows) can dispatch jobs idempotently, pull versioned results through RBAC-protected endpoints, retrieve large artifacts via controlled **Deuxfleurs Garage S3 Claim-Check** links, and react automatically to state transitions through a **Transactional Outbox** and **pluggable EventSink layer** (**NATS JetStream native · Kafka/Redpanda zero-lock-in ready**).

---

## End-to-End Integration Flow

```mermaid
sequenceDiagram
  autonumber
  participant Ext as External Client (ERP / API)
  participant CP as CronForge Control Plane
  participant DB as SQLite WAL / PostgreSQL 16
  participant S3 as Deuxfleurs Garage S3 (Claim-Check)
  participant Bus as Pluggable EventSink (NATS Native / Kafka Ready)

  Ext->>CP: POST /api/v1/jobs/{id}/dispatch (Idempotency-Key + correlationId)
  CP->>DB: Insert job_run + run_results (PENDING)
  CP-->>Ext: 202 Accepted { runId, resultUrl, ackUrl }

  Note over CP: Job executes (Local / Rust Runner / Remote Agent)
  CP->>S3: PUT artifact object (SHA-256 verified, private bucket)
  CP->>DB: Tx: Update run_results (READY) + Insert state_outbox_events (result.ready)
  CP->>Bus: Fan-out result.ready (NATS JetStream / Kafka Adapter)
  CP-->>Ext: Optional HKDF-signed callback (Claim-Check: runId + resultUrl + sha256)

  Ext->>CP: GET /api/v1/runs/{runId}/result?presign=true (Bearer RBAC)
  CP-->>Ext: 200 OK cronforge.result.v1 + artifact descriptors (short-lived SigV4 URL)

  Ext->>S3: GET pre-signed SigV4 URL (TTL 5m, zero S3 credentials exposed)
  S3-->>Ext: Artifact bytes (verified against SHA-256)

  Ext->>CP: POST /api/v1/runs/{runId}/result/ack
  CP->>DB: Tx: READY → CONSUMED + Outbox (result.consumed) + Audit Log
  CP->>CP: Evaluate State-Transition Rules (e.g. TRIGGER_JOB cleanup)
  CP->>Bus: Fan-out result.consumed
```

---

## 1. Versioned Result Contract (`cronforge.result.v1`) & Pull State Machine

Every asynchronous run exposes a **strictly versioned envelope** (`schemaVersion: "cronforge.result.v1"`) so downstream consumers can integrate safely and evolve business schemas (`output.dataSchema`, e.g. `erp.invoice.export.v1`) without breaking the transport wrapper.

### Protected Pull State Machine

| State | HTTP Status (`GET /result`) | Meaning & Operational Behavior |
|---|---|---|
| `PENDING` | `202 Accepted` (`Retry-After: 3`) | Job is queued or actively running; client backs off and retries or waits for signed callback. |
| `READY` | `200 OK` | Run succeeded; structured `output.data` (secret-redacted), `output.artifacts`, and `integrity.sha256` are ready for consumption. |
| `CONSUMED` | `200 OK` | External consumer explicitly called `POST /api/v1/runs/{runId}/result/ack`; consumption timestamp & actor recorded in Audit Log. |
| `FAILED` | `200 OK` | Execution terminated with failure/timeout; error context and exit code are returned inside the same contract. |
| `EXPIRED` | `410 Gone` | Configurable `RESULT_DEFAULT_TTL_SEC` elapsed; payload is no longer available for retrieval. |

### Key Enterprise Guarantees
- **Idempotent Dispatch**: Passing `Idempotency-Key` (header or request body) guarantees that network retries never trigger duplicate batch runs — CronForge returns `200 OK` with `X-Idempotent-Replay: true` and the original `runId`.
- **Business Correlation Lookup**: Consumers can pull results either by `runId` (`GET /api/v1/runs/{runId}/result`) or directly by their own ERP/order identifier (`GET /api/v1/async/results/by-correlation/{correlationId}`).
- **Default Claim-Check Callbacks**: Outbound `callbackUrl` notifications are signed with domain-separated HKDF-SHA256 subkeys and, by default (`includeOutputInCallback: false`), carry only `runId`, `resultUrl`, and `sha256` — keeping sensitive payloads behind RBAC-authenticated Pull endpoints.

```json
{
  "schemaVersion": "cronforge.result.v1",
  "runId": "run_8a3c41e920b1",
  "jobId": "job_1c8f02a49b11",
  "correlationId": "erp-batch-20261204-01",
  "delivery": {
    "state": "READY",
    "availableAt": "2026-12-04T10:00:01.480Z",
    "consumedAt": null,
    "expiresAt": "2026-12-05T10:00:01.480Z",
    "fetchCount": 1
  },
  "execution": {
    "status": "SUCCESS",
    "exitCode": 0,
    "durationMs": 1360
  },
  "output": {
    "format": "json",
    "dataSchema": "erp.invoice.export.v1",
    "data": { "recordsExported": 420, "status": "ok" },
    "artifacts": [
      {
        "artifactId": "art_91f2a0c8",
        "name": "invoices-2026-12-04.csv",
        "mimeType": "text/csv",
        "sizeBytes": 18420,
        "sha256": "e3b0c44298fc1c149afbf4c8996fb924...",
        "storage": "garage_s3",
        "downloadUrl": "/api/v1/runs/run_8a3c41e920b1/artifacts/art_91f2a0c8/download",
        "presignedUrl": "https://garage.internal/cronforge-logs/artifacts/...?X-Amz-Signature=...",
        "expiresAt": "2026-12-04T10:05:01.480Z"
      }
    ]
  },
  "integrity": {
    "sha256": "a4f81c2e...",
    "redactedSecrets": true
  }
}
```

---

## 2. Controlled Claim-Check Artifact Retrieval (Deuxfleurs Garage S3)

Rather than stuffing multi-megabyte CSVs, PDFs, or Parquet exports into JSON API responses or event brokers, CronForge implements the **Claim-Check pattern**:

1. **Private Object Storage**: Artifacts uploaded via `POST /api/v1/runs/{runId}/artifacts` (or produced by runs) are hashed (`SHA-256`), recorded in `run_artifacts` with a strict TTL, and stored in **Deuxfleurs Garage S3** (when configured) or an isolated, path-traversal-guarded local artifact store.
2. **Two Controlled Download Modes** (`GET /api/v1/runs/{runId}/artifacts/{artifactId}/download`):
   - **Short-Lived AWS SigV4 Pre-Signed URL (`?mode=presign`)**: When Garage S3 is active, CronForge mints a query-signed `GET` URL (`ARTIFACT_PRESIGN_TTL_SEC`, default `300s`). The client downloads directly from Garage S3 without overloading the Control Plane and **without ever receiving S3 access keys**.
   - **Audited Control-Plane Stream (`?mode=stream`, default)**: Enforces RBAC (`runs:read`), checks TTL (`410 Gone` if expired), sets `X-Artifact-Sha256` and `Cache-Control: private, no-store`, and records an immutable `ARTIFACT_DOWNLOADED` entry in the SHA-256 hash-chained Audit Log.

---

## 3. Transactional Outbox & Event-Driven State-Transition Actions

Every meaningful lifecycle transition (`run.queued`, `run.started`, `run.succeeded`, `run.failed`, `result.ready`, `result.consumed`, `result.expired`, `artifact.stored`) is persisted inside the **Transactional Outbox (`state_outbox_events`)** in the same SQLite/PostgreSQL database as the job state — eliminating dual-write race conditions.

### Configurable State-Transition Rules (`/api/v1/events/rules`)

Teams can declaratively wire reactive automation on top of state transitions without writing custom glue daemons:

- **`TRIGGER_JOB`**: Automatically dispatch another CronForge job when an event fires — e.g. trigger a *Staging Cleanup Job* strictly after an external ERP calls `POST /result/ack` (`result.consumed`), or launch an *Anomaly Remediation Job* when `run.failed` matches a specific tag. Built-in recursion-depth guards prevent accidental trigger loops.
- **`WEBHOOK_PUSH`**: Push an SSRF-validated, HMAC-SHA256-signed event payload to an external endpoint.
- **`AUDIT_NOTE`**: Append a structured compliance note into the immutable SHA-256 hash-chained Audit Log.

---

## 4. Pluggable Event Bus Strategy: NATS JetStream Native · Kafka-Ready (Zero Lock-In)

A deliberate architectural decision in CronForge is **never forcing operators to deploy Apache Kafka just to run an orchestrator**, while ensuring that **enterprise organizations already standardized on Kafka or Redpanda can integrate with zero architectural rewrites**.

```mermaid
flowchart LR
  OUTBOX[("Transactional Outbox<br/>state_outbox_events<br/>(SQLite / PostgreSQL 16)")] --> ENGINE["ResultDeliveryService<br/>Event Dispatcher"]
  ENGINE --> RULES["In-Process State-Transition Rules<br/>TRIGGER_JOB · WEBHOOK_PUSH · AUDIT_NOTE"]
  ENGINE --> IFACE["Pluggable EventSink Interface<br/>(server/resultDelivery.ts)"]
  IFACE --> NATS["NatsJetStreamEventSink<br/>Native · Zero Extra Infra in HA Mode<br/>Subject: cronforge.events.&lt;type&gt;"]
  IFACE --> KAFKA["KafkaRestEventSink<br/>Zero Hard npm/Broker Dependency<br/>Activated via KAFKA_REST_PROXY_URL<br/>(Kafka REST Proxy / Redpanda Pandaproxy)"]
```

### Why This Design Matters (Architecture & Consulting Rationale)

| Criteria | Native NATS JetStream (Default High-Scale) | Optional Kafka / Redpanda Adapter (`KafkaRestEventSink`) |
|---|---|---|
| **Operational Footprint** | Single ~20 MB binary; already powers CronForge's HA Remote Agent mesh & cross-pod SSE fan-out. | **Zero hard dependency** — no mandatory JVM/KRaft cluster or heavyweight npm driver bundled by default. |
| **Activation** | Automatic when `NATS_URL` is configured. | Drop-in activation via `KAFKA_REST_PROXY_URL` + `KAFKA_TOPIC_PREFIX` (compatible with Confluent REST Proxy & Redpanda Pandaproxy). |
| **Delivery Guarantee** | Backed by CronForge's `state_outbox_events` Transactional Outbox (at-least-once with event IDs for idempotent consumers). | Same `state_outbox_events` Transactional Outbox — and easy to swap for Debezium CDC on PostgreSQL 16 in ultra-high-volume enterprise deployments. |
| **Runtime Visibility** | Live sink status exposed via `GET /api/v1/events/outbox` (`sinks[]` reports `hardDependency: false`). | Live sink status exposed via `GET /api/v1/events/outbox` (`kafka-adapter`). |

!!! tip "Verify Live in Scalar OpenAPI 3.1"
    You can test the entire flow interactively in **[Scalar API Reference](../api-reference.md)**: authenticate via `POST /api/v1/auth/demo-login`, dispatch a job via `POST /api/v1/jobs/{jobId}/dispatch`, pull the versioned envelope via `GET /api/v1/runs/{runId}/result`, call `POST /api/v1/runs/{runId}/result/ack`, and inspect `GET /api/v1/events/outbox`.
