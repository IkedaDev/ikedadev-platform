# syntax=docker/dockerfile:1.7

# ==============================================================================
# Pinned Rust + cargo-chef base image (override via --build-arg if upgrading)
# ==============================================================================
ARG CARGO_CHEF_IMAGE=lukemathwalker/cargo-chef:latest-rust-1.95-bookworm

# ==============================================================================
# Stage 1: Recipe Planner (cargo-chef)
# ==============================================================================
FROM ${CARGO_CHEF_IMAGE} AS planner
WORKDIR /app
COPY . .
RUN cargo chef prepare --recipe-path recipe.json

# ==============================================================================
# Stage 2: Dependencies Caching & Parametrized Feature Build
# Usage:
#   docker build -f services/ikeda-monolith/Dockerfile --build-arg FEATURES="lite" .
#   docker build -f services/ikeda-monolith/Dockerfile --build-arg FEATURES="identity,crm,events" .
#   docker build -f services/ikeda-monolith/Dockerfile --build-arg FEATURES="full" .
# Note: --no-default-features guarantees dev-auth stays disabled in all builds.
# ==============================================================================
FROM ${CARGO_CHEF_IMAGE} AS builder
WORKDIR /app

ARG FEATURES="lite"

RUN apt-get update && apt-get install -y --no-install-recommends \
    pkg-config \
    libssl-dev \
    && rm -rf /var/lib/apt/lists/*

COPY --from=planner /app/recipe.json recipe.json
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    cargo chef cook --release --recipe-path recipe.json -p ikeda-monolith --no-default-features --features "${FEATURES}"

# Copies full workspace sources including services/*/migrations/ (embedded at compile time
# by sqlx::migrate!("./migrations")) without invalidating the cargo-chef dependency layer.
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    cargo build --release -p ikeda-monolith --no-default-features --features "${FEATURES}"

# ==============================================================================
# Stage 3: Minimal Debian Bookworm Runtime Image (Non-Root, No dev-auth)
# ==============================================================================
FROM debian:bookworm-slim AS runtime
WORKDIR /app

LABEL org.opencontainers.image.title="ikeda-monolith" \
      org.opencontainers.image.description="IkedaDev Modular Monolith (Rust/Axum, multi-tenant RLS)" \
      org.opencontainers.image.source="https://github.com/ikedadev/ikedadev-platform"

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    libssl3 \
    && rm -rf /var/lib/apt/lists/*

RUN useradd -u 10001 -U -s /bin/sh appuser

ENV PORT=8080 \
    HOST=0.0.0.0 \
    APP_ENV=production \
    MONOLITH_DB_MAX_CONNECTIONS=4 \
    RUST_LOG=info,sqlx=warn,tower_http=info

COPY --from=builder /app/target/release/ikeda-monolith /app/ikeda-monolith

USER appuser:appuser

EXPOSE 8080

ENTRYPOINT ["/app/ikeda-monolith"]
