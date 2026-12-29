# Next.js Frontend Dockerfile
#
# Two build contexts:
#   - `development` builds with context apps/web (docker-compose.yml, source
#     bind-mounted, deps installed at container start).
#   - `builder` / `production` build with the REPO ROOT as context
#     (build-prod-images.yml), so the install uses the workspace
#     pnpm-lock.yaml and the root package.json `pnpm.overrides`. With
#     context apps/web there was no lockfile to copy, so prod resolved
#     dependencies fresh (different React / sharp / Playwright versions
#     from the ones CI tests, and none of the security overrides).
FROM node:26-alpine AS base

WORKDIR /app
RUN apk add --no-cache libc6-compat
# Node >= 25 images no longer bundle corepack — install it before enabling.
# corepack@latest (not a pin) is deliberate: stale corepack versions break when
# the npm registry rotates signing keys, and the pnpm version that actually
# runs stays deterministic via the packageManager field in package.json.
RUN npm install -g corepack@latest && corepack enable
ENV NEXT_TELEMETRY_DISABLED=1

# Development stage
FROM base AS development

COPY package.json pnpm-lock.yaml* ./
RUN pnpm install 2>/dev/null || echo "No package.json yet"

COPY . .

ENV NODE_ENV=development

# Run with HTTPS if certificates exist, otherwise HTTP
CMD ["sh", "-c", "if [ -f /app/certs/localhost-key.pem ]; then node server.js; else pnpm run dev:http; fi"]

# Builder stage (repo-root context)
FROM base AS builder

# Workspace manifests first so the install layer only rebuilds when they
# change. --filter scopes the install to the web app; the other workspace
# packages' package.json files aren't needed for a filtered frozen install.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter vacation-price-tracker-web

COPY apps/web apps/web
WORKDIR /app/apps/web

# NEXT_PUBLIC_* values are inlined into the client bundle at build time, so the
# API base URL must be set here — a runtime env var would not reach the browser.
# Defaults to the dev URL; CI passes the prod origin via --build-arg.
ARG NEXT_PUBLIC_API_URL=https://localhost:8000
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}

# The site's own origin, for the image address in link previews.
ARG NEXT_PUBLIC_SITE_URL=https://localhost:3000
ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL}

# next/font/google downloads the font files from fonts.gstatic.com during the
# build, and a transient fetch failure there surfaces as a hard "module not
# found" error in the generated font CSS. Retry once so a network blip doesn't
# fail the image build (and block the deploy); a real compile error still
# fails both attempts.
RUN pnpm run build || { echo "next build failed; retrying once in 15s" >&2; sleep 15; pnpm run build; }

# Production stage
FROM base AS production

ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME="0.0.0.0"

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

# Next standalone output: server.js + the node_modules files it imports,
# laid out from the workspace root (outputFileTracingRoot), so the server
# lives at apps/web/server.js. Static assets and public/ sit next to it.
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder /app/apps/web/public ./apps/web/public

USER nextjs

EXPOSE 3000

CMD ["node", "apps/web/server.js"]
