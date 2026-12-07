# Enterprise Security & Defense-in-Depth

CronForge is built under a **zero-trust, defense-in-depth** engineering posture suitable for regulated enterprise deployments and security-conscious client engagements. Every critical control is backed by automated PoC regression tests in `tests/security-audit-regression.test.ts`.

## Security Architecture Layers

| Layer | Mechanism | Engineering Detail |
|---|---|---|
| **Cryptographic Vault & KMS** | `AES-256-GCM` + `HKDF-SHA256` | Envelope encryption with versioned master keys (`kms_keys`), atomic zero-downtime key rotation, and domain-separated HKDF subkeys for async callback tokens. |
| **Authentication & MFA** | `scrypt` + TOTP + OIDC PKCE/JWKS | Per-user salted `scrypt` password hashes, `HttpOnly`/`SameSite=Lax` sessions, RFC 6238 TOTP MFA with recovery codes, OIDC SSO with JWKS signature verification, and scoped API keys. |
| **CSRF & Session Protection** | Double-Layer Guard | Mutating cookie-authenticated requests require both a synchronized `X-CSRF-Token` header and `X-Requested-With` verification, paired with global `401` session expiration handling in the SPA. |
| **Authorization (RBAC)** | Customizable Roles Matrix | Fine-grained permission checks across every API route, including strict `secrets:read` gating on connector diagnostics and custom enterprise role definitions. See [RBAC Roles & Permissions Matrix](../generated/rbac-matrix.md). |
| **SSRF & Egress Isolation** | DNS + Dual-Stack IPv4/IPv6 Guard | Blocks loopback, RFC 1918 private subnets, link-local, NAT64, IPv4-mapped IPv6 (`::ffff:a9fe:a9fe`), and cloud metadata endpoints (`169.254.169.254`, `fd00:ec2::254`, `100.100.100.200`). Enforces `redirect: 'manual'` rejection on internal S3/webhook calls and strips `Authorization`/`Cookie` headers across cross-origin redirects. |
| **Filesystem & Container Isolation** | Allowlisted Mounts + Symlink Escape Guard | Host-to-container bind mounts are validated against an explicit allowlist using `fs.realpathSync` to defeat symlink escapes targeting `/etc`, `/root`, `/proc`, or Docker/Podman sockets. |
| **Remote Agent Trust** | Single-Use Enrollment + mTLS + Ed25519 | Agents enroll via time-limited single-use tokens under sliding-window rate limits, pin optional **Mutual TLS (`mTLS`)** client certificate fingerprints, and verify asymmetric **Ed25519** signatures on release manifests. |
| **Tamper-Evident Compliance** | SHA-256 Hash Chain + Merkle Anchoring | Every sensitive action appends to an immutable SHA-256 hash-chained Audit Log with periodic Merkle-root batch anchoring and encrypted point-in-time backup snapshots. |
| **Secret Redaction** | Recursive Runtime Scrubbing | Vault secrets are recursively scrubbed from live SSE streams, persisted run logs, XCom payloads, and native connector test responses before storage or transmission. |

## Cryptographic Key Lifecycle

```mermaid
flowchart LR
  MK["CRONFORGE_MASTER_KEY<br/>(256-bit Root Entropy)"] -->|HKDF-SHA256<br/>info: vault-vN| DEK["Versioned Data Encryption Keys<br/>(kms_keys table)"]
  MK -->|HKDF-SHA256<br/>info: callback-hmac-v1| CBK["Domain-Separated Callback Key<br/>(Async Webhook Signatures)"]
  DEK -->|AES-256-GCM<br/>96-bit Random IV + Auth Tag| SEC["Encrypted Vault Secrets<br/>& Encrypted Backup Snapshots"]
```

Rotating a key via `POST /api/v1/security/kms/rotate` mints a new key version and re-encrypts active Vault entries atomically inside a database transaction—eliminating plaintext exposure or service downtime.

## Automated Security Regression Coverage

1. **IPv4-Mapped IPv6 SSRF Bypass**: Verifies `http://[::ffff:169.254.169.254]/latest/meta-data` and hex-encoded equivalents are rejected before socket creation.
2. **Symlink Mount Escape**: Creates a symlink inside an allowlisted directory pointing to `/etc/passwd` and confirms `validateContainerMountPath()` rejects it.
3. **Garage S3 Redirect Hijack**: Verifies `302` redirect responses from S3 endpoints are blocked rather than followed with AWS SigV4 credentials.
4. **Connector Diagnostics Privilege Escalation**: Confirms users without `secrets:read` cannot leak secret values via SFTP/SMTP test endpoints and that error traces scrub secret literals.
5. **Callback Key Isolation**: Confirms webhook callback signatures use a dedicated HKDF subkey distinct from raw Vault encryption key material.
6. **Agent Enrollment Brute-Force Protection**: Confirms repeated invalid enrollment attempts trigger sliding-window HTTP `429` throttling.

## Related Auto-Generated References

- [RBAC Roles & Permissions Matrix](../generated/rbac-matrix.md)
- [Environment Variables](../generated/environment-variables.md)
- [Interactive API Reference (Scalar)](../api-reference.md)
