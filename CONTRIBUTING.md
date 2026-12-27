# Contributing to CronForge

Thank you for your interest in contributing to CronForge!

AI coding agents (Claude Code, Codex, Copilot and others) follow [AGENTS.md](./AGENTS.md), which holds
the commands and rules for automated work on this repository. This guide is for human contributors.

## Local Development Setup

1. Fork the repository on GitHub and clone your fork.
2. Copy `.env.example` to `.env` (never commit `.env` or local `data/` database directories).
3. Install dependencies:
   ```bash
   npm ci
   ```
4. Start the development server (runs embedded PostgreSQL 18 via PGlite in `./data/pg18`):
   ```bash
   npm run dev   # or: make dev
   ```

## Engineering & Security Standards

- **TypeScript Strictness & Architecture Guardrails**: All changes must pass `npm run lint` (`tsc --noEmit` and `check-architecture.mjs --strict-pg`) with zero errors.
- **Automated Tests**: Add or update tests under `tests/` for any bug fix, new API route, or security hardening change. Run `npm test` before opening a Pull Request.
- **Security by Default**:
  - Never hardcode credentials, tokens, or secrets in source code or config files.
  - Validate all untrusted inputs with Zod schemas and use parameterized SQL queries only.
  - Enforce RBAC permission guards (`requirePermission`) on every mutating or sensitive endpoint.
  - Never render untrusted strings via `dangerouslySetInnerHTML`.
- **Modular Structure**: Keep backend routes cleanly organized under `server/routes/` and frontend panels modular under `src/components/`.

## Pull Request Checklist

- [ ] `npm run lint` passes with zero errors.
- [ ] `npm test` passes 100%.
- [ ] `npm run build` completes cleanly.
- [ ] No `.env`, `data/`, `.db` files, personal screenshots, or local artifacts are committed. The product screenshot at `docs/assets/showcase.png` is the exception and follows the rule in [AGENTS.md](./AGENTS.md#showcase-image).
- [ ] `README.md`, `README.it.md`, or `.env.example` is updated (and `npm run docs:sync` run) if new options, migrations, or endpoints were introduced.

## Licensing of Contributions (CLA)

By submitting a Pull Request or other Contribution to CronForge, you confirm that:

1. Your Contribution is original work (or you have the legal right to submit it) and is licensed under the [Apache License 2.0](./LICENSE).
2. You grant the CronForge project maintainer a perpetual, worldwide, non-exclusive, royalty-free, irrevocable copyright and patent license to reproduce, modify, sublicense, redistribute, and relicense your Contribution under both the Apache License 2.0 and alternative or commercial license terms, while you retain full copyright ownership of your own Contribution.


