# ==============================================================================
# Stage 1: Recipe Planner (cargo-chef)
# ==============================================================================
FROM lukemathwalker/cargo-chef:latest-rust-1-bookworm AS planner
WORKDIR /app
COPY . .
RUN cargo chef prepare --recipe-path recipe.json

# ==============================================================================
# Stage 2: Dependencies Caching & Parametrized Feature Build
# Usage:
#   docker build -f services/ikeda-monolith/Dockerfile --build-arg FEATURES="lite" .
#   docker build -f services/ikeda-monolith/Dockerfile --build-arg FEATURES="identity,crm,events" .
#   docker build -f services/ikeda-monolith/Dockerfile --build-arg FEATURES="full" .
# ==============================================================================
FROM lukemathwalker/cargo-chef:latest-rust-1-bookworm AS builder
WORKDIR /app

ARG FEATURES="lite"

RUN apt-get update && apt-get install -y pkg-config libssl-dev && rm -rf /var/lib/apt/lists/*

COPY --from=planner /app/recipe.json recipe.json
RUN cargo chef cook --release --recipe-path recipe.json -p ikeda-monolith --no-default-features --features "${FEATURES}"

COPY . .
RUN cargo build --release -p ikeda-monolith --no-default-features --features "${FEATURES}"

# ==============================================================================
# Stage 3: Minimal Debian Bookworm Runtime Image (Non-Root, No dev-auth)
# ==============================================================================
FROM debian:bookworm-slim AS runtime
WORKDIR /app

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
