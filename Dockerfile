# =============================================================================
# Virvi V2 — Production Dockerfile
# One image for all modes (single / scalable / cloud). Behavior controlled by
# environment variables at runtime. See .env.example for full reference.
# =============================================================================

# Build the Cast worker separately so the runtime needs neither Go nor a compiler.
FROM golang:1.26-alpine@sha256:4d2cf55d41880773be5cf6ad35fbdd53d3555d44e476a7892594482eac973bbe AS cast-worker
WORKDIR /relay
COPY apps/cast-relay/go.mod apps/cast-relay/go.sum ./
RUN go mod download
COPY apps/cast-relay/*.go ./
RUN CGO_ENABLED=0 go build -mod=readonly -trimpath -buildvcs=false -ldflags="-s -w" -o /virvi-cast-relay .

# ── Stage 1: Build ───────────────────────────────────────────────────────────
# Pinned by digest so a build of the same commit later uses the same Node (LIV-165: reproducible website files)
FROM node:20-alpine@sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293 AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

# Copy workspace config and package manifests first (layer cache)
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY patches ./patches
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/streaming/package.json apps/streaming/
COPY apps/docs/package.json apps/docs/
COPY packages/shared/package.json packages/shared/
COPY packages/proof-verify/package.json packages/proof-verify/
COPY packages/core/package.json packages/core/
COPY packages/client/package.json packages/client/
COPY packages/hud/package.json packages/hud/
COPY packages/adapter-dcl/package.json packages/adapter-dcl/
COPY packages/hyperfy-app/package.json packages/hyperfy-app/

RUN pnpm install --frozen-lockfile

# Copy source and build everything
COPY . .

# NEXT_PUBLIC_* vars are inlined at build time by Next.js.
# Set via Railway env vars or --build-arg.
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_WSS_URL
ARG NEXT_PUBLIC_DOCS_URL
ARG NEXT_PUBLIC_DISCORD_URL
ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY
# The build's commit SHA (error reports' release, LIV-66): Railway passes RAILWAY_GIT_COMMIT_SHA, which the build RUN
# below sees as an ARG (next.config.ts reads it); NEXT_PUBLIC_RELEASE overrides it
ARG NEXT_PUBLIC_RELEASE
ARG RAILWAY_GIT_COMMIT_SHA
# Set by CI (.github/workflows/release.yml): the full commit SHA and the run that built this image (LIV-165)
ARG VIRVI_COMMIT
ARG VIRVI_BUILD_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_WSS_URL=$NEXT_PUBLIC_WSS_URL
ENV NEXT_PUBLIC_DOCS_URL=$NEXT_PUBLIC_DOCS_URL
ENV NEXT_PUBLIC_DISCORD_URL=$NEXT_PUBLIC_DISCORD_URL
ENV NEXT_PUBLIC_TURNSTILE_SITE_KEY=$NEXT_PUBLIC_TURNSTILE_SITE_KEY
ENV NEXT_PUBLIC_RELEASE=$NEXT_PUBLIC_RELEASE

RUN pnpm turbo build

# The release record (LIV-165): every website file's SHA-256, and what this image was built from, including the public
# NEXT_PUBLIC_* values a rebuild needs to match (they are in the served JavaScript anyway; nothing secret goes here)
RUN node scripts/release-manifest.mjs apps/web/out > apps/web/out/release-manifest.json \
    && node scripts/build-info.mjs > build-info.json \
    && if [ -n "$VIRVI_COMMIT" ]; then printf '%s\n' "$VIRVI_COMMIT" | cut -c1-12 > RELEASE; fi
# ^ a CI build names its release after the commit, as stamp-release.sh does for `railway up` (otherwise it's 'dev')

# Copy the Next.js static export into the dashboard directory and verify versioned migrations exist
RUN cp -r apps/web/out dashboard \
    && echo "--- Dashboard & migrations verification ---" \
    && ls -la dashboard/ \
    && test -f dashboard/index.html \
    && test -f apps/server/drizzle/meta/_journal.json \
    && echo "--- Dashboard & migrations OK ---"

# Remove source files to reduce image size (keep dist, drizzle migrations, and node_modules)
RUN find apps/server/src -name '*.ts' -delete 2>/dev/null; \
    find packages -name '*.ts' -not -path '*/node_modules/*' -not -path '*/creator-hub-item/*' -delete 2>/dev/null; \
    rm -rf apps/web/src apps/docs/src apps/streaming/src test-scenes .git; \
    true

# ── Stage 2: Runtime ─────────────────────────────────────────────────────────
FROM node:20-alpine@sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293
WORKDIR /app

# Optional: FFmpeg for HLS streaming support, plus DejaVu fonts for server-rendered OG profile cards
RUN apk add --no-cache ffmpeg font-dejavu fontconfig

# Copy the entire built monorepo owned by non-root `node` user (LIV-258)
COPY --from=builder --chown=node:node /app ./
COPY --from=cast-worker --chmod=0555 /virvi-cast-relay /app/virvi-cast-relay

# Create uploads/private directories and make entrypoint executable
RUN mkdir -p /app/uploads /app/private \
    && chown -R node:node /app/uploads /app/private \
    && chmod +x apps/server/entrypoint.sh

ENV NODE_ENV=production
ENV DASHBOARD_DIR=/app/dashboard
ENV npm_config_cache=/tmp/.npm

USER node

# Entrypoint: sync DB schema then start server
CMD ["apps/server/entrypoint.sh"]
