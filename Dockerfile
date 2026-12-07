# ============================================================================
# CronForge Enterprise Multi-Stage Production Container
# Includes Control Plane UI, Node 22 runtime, Native Zero-Python Connectors,
# and compiled native Rust execution runner.
# ============================================================================

FROM rust:1.85-bookworm AS rust-builder
WORKDIR /build/rust-runner
COPY rust-runner/Cargo.toml rust-runner/Cargo.lock* ./
COPY rust-runner/src ./src
RUN cargo build --release

FROM node:22-bookworm-slim AS app-builder
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps
COPY . .
COPY --from=rust-builder /build/rust-runner/target/release/rust-runner /build/rust-runner/target/release/rust-runner
RUN node scripts/package-release.mjs \
  --platform linux \
  --arch "$(node -p process.arch)" \
  --out-dir /staged \
  --rust-bin /build/rust-runner/target/release/rust-runner \
  --install-prod-deps

FROM node:22-bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /app/data /app/config \
  && chown -R node:node /app

COPY --from=app-builder --chown=node:node /staged /app

USER node

ENV NODE_ENV=production
ENV PORT=3000
ENV CRONFORGE_DB_PATH=/app/data/cronforge.db
ENV EXECUTION_BACKEND=rust
ENV RUST_RUNNER_BIN=/app/bin/rust-runner

VOLUME ["/app/data", "/app/config"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT}/api/v1/health || exit 1

CMD ["node", "/app/app/control-plane.mjs"]
