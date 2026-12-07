# Security Policy

## Supported Versions

Security patches are applied to the latest `main` branch and active GitHub release tags.

| Version | Supported |
|---|---|
| `main` (latest) | Yes |
| Older commits | No |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues or pull requests.

Instead, use **GitHub Private Vulnerability Reporting** (*Security → Advisories → Report a vulnerability*) or contact the repository maintainer directly. Please include:

1. A clear description of the vulnerability and affected endpoint or module.
2. Step-by-step reproduction instructions or a minimal proof of concept.
3. Suggested remediation or impact assessment if available.

We aim to acknowledge reports within 48 hours and coordinate a fix before public disclosure.

## Production Hardening Checklist

When deploying CronForge in production, always verify the following:

1. **Master Key**: Set `CRONFORGE_MASTER_KEY` to a 32-byte random hex/base64 secret (`openssl rand -hex 32`). Never reuse development keys.
2. **Admin Credentials**: Set `CRONFORGE_INITIAL_ADMIN_PASSWORD` before first boot, enable TOTP MFA for admin accounts, and set `ALLOW_DEMO_LOGIN=false`.
3. **Database & Storage Secrets**: Set a strong `POSTGRES_PASSWORD` (required by `docker-compose.highscale.yml`) and replace all `<REPLACE_WITH_...>` placeholders in `garage.toml`.
4. **TLS & Reverse Proxy**: Terminate HTTPS in front of CronForge, set `STRICT_FRAME_OPTIONS=true`, and enable Agent mTLS (`required`) for remote worker fleets.
5. **Operational Endpoints**: Enable Bearer token protection on `/metrics` and authenticated access on `/api/docs` from *Enterprise Security → Cluster HA & Endpoints*.
6. **Least Privilege**: Assign operators and automated API keys only the specific permissions required via the RBAC Roles matrix.
