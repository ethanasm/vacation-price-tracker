#!/usr/bin/env bash
# Regenerates the README gallery in docs/screenshots/.
#
#   pnpm screenshots:readme
#
# Needs the Docker dev stack's `db`, `redis` and `temporal` containers up (the
# API won't start without Temporal; it gets its own task queue, so nothing it
# enqueues reaches the dev worker). Everything else
# is throwaway: a `vpt_readme` database seeded with a made-up traveler, an API
# on :8011 against it, `next dev` on :3211, and an Expo web export of the
# mobile app on :3212, built with the e2e sign-in bypass and a token for the
# seeded user. The dev database is never touched. See
# apps/web/e2e/readme-screenshots.spec.ts for what gets captured.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

API_PORT=8011
WEB_PORT=3211
MOBILE_PORT=3212
DB_CONTAINER="${README_DB_CONTAINER:-db}"
DB_NAME=vpt_readme
SECRET="readme-$(openssl rand -hex 24)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/vpt-readme.XXXXXX")"
OUT_DIR="$ROOT/docs/screenshots"
PIDS=()
PORTS_CHECKED=0

# `next dev` rewrites next-env.d.ts and writes AGENTS.md; put both back.
cp apps/web/next-env.d.ts "$WORK/next-env.d.ts"
AGENTS_EXISTED=0
[ -e apps/web/AGENTS.md ] && AGENTS_EXISTED=1

cleanup() {
  local status=$?
  for pid in ${PIDS[@]+"${PIDS[@]}"}; do kill "$pid" 2>/dev/null || true; done
  # The servers run under wrapper processes (uv, pnpm), so also stop whatever
  # listens on our ports; the port check below guarantees they were free.
  if [ "$PORTS_CHECKED" = 1 ]; then
    for port in $API_PORT $WEB_PORT $MOBILE_PORT; do
      lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null | xargs kill 2>/dev/null || true
    done
  fi
  wait 2>/dev/null || true
  cp "$WORK/next-env.d.ts" apps/web/next-env.d.ts || true
  [ "$AGENTS_EXISTED" = 1 ] || rm -f apps/web/AGENTS.md
  if [ "$status" -ne 0 ]; then
    echo "Logs kept in $WORK" >&2
  else
    rm -rf "$WORK"
  fi
}
trap cleanup EXIT
# Without this an interrupted run reaches cleanup with status 0 and deletes its logs.
trap 'exit 130' INT TERM

for port in $API_PORT $WEB_PORT $MOBILE_PORT; do
  if lsof -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is already in use; stop that server first." >&2
    exit 1
  fi
done
PORTS_CHECKED=1

# The seed and the API reach the same container `docker exec` uses below, and
# the database name is always $DB_NAME (seed.py refuses any other).
DB_PORT="$(docker port "$DB_CONTAINER" 5432/tcp | head -1 | sed 's/.*://')"
DB_USER="$(docker exec "$DB_CONTAINER" printenv POSTGRES_USER 2>/dev/null || echo postgres)"
DB_PASSWORD="$(docker exec "$DB_CONTAINER" printenv POSTGRES_PASSWORD)"
DB_URL="postgresql+asyncpg://$DB_USER:$DB_PASSWORD@127.0.0.1:$DB_PORT/$DB_NAME"

# The API reads only what is set here: no .env, no dev keys.
api_env() {
  env -i PATH="$PATH" HOME="$HOME" \
    DATABASE_URL="$DB_URL" SECRET_KEY="$SECRET" ENVIRONMENT=development \
    GOOGLE_CLIENT_ID=readme GOOGLE_CLIENT_SECRET=readme GROQ_API_KEY= \
    REDIS_URL=redis://localhost:6379/9 TEMPORAL_ADDRESS=localhost:7233 \
    TEMPORAL_TASK_QUEUE=vpt-readme-screenshots \
    CORS_ALLOWED_ORIGINS="http://localhost:$WEB_PORT,http://localhost:$MOBILE_PORT" \
    FRONTEND_URL="http://localhost:$WEB_PORT" \
    "$@"
}

wait_for() {
  local url=$1 pid=$2 log=$3
  for _ in $(seq 1 120); do
    curl -sf -o /dev/null "$url" && return 0
    kill -0 "$pid" 2>/dev/null || break
    sleep 2
  done
  echo "$url did not come up; last log lines:" >&2
  tail -30 "$log" >&2
  exit 1
}

echo "==> Seeding $DB_NAME"
docker exec "$DB_CONTAINER" psql -q -U "$DB_USER" -c "DROP DATABASE IF EXISTS $DB_NAME WITH (FORCE)" -c "CREATE DATABASE $DB_NAME"
for script in seed legs; do
  (cd apps/api && api_env uv run python "../../scripts/readme-screenshots/$script.py" "$WORK/seed.json") >"$WORK/seed.log" 2>&1 \
    || { tail -30 "$WORK/seed.log" >&2; exit 1; }
done
USER_ID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["ids"]["user"])' "$WORK/seed.json")"
TOKEN="$(cd apps/api && uv run python -c '
import sys, time, jwt
print(jwt.encode({"sub": sys.argv[1], "type": "access", "exp": int(time.time()) + 4 * 3600}, sys.argv[2], algorithm="HS256"))
' "$USER_ID" "$SECRET")"

echo "==> Starting the API on :$API_PORT"
(cd apps/api && api_env uv run uvicorn app.main:app --port "$API_PORT") >"$WORK/api.log" 2>&1 &
PID=$!; PIDS+=("$PID")
wait_for "http://localhost:$API_PORT/health" "$PID" "$WORK/api.log"

echo "==> Starting the web dev server on :$WEB_PORT"
(cd apps/web && SECRET_KEY="$SECRET" NEXT_PUBLIC_API_URL="http://localhost:$API_PORT" \
  exec pnpm exec next dev -p "$WEB_PORT") >"$WORK/web.log" 2>&1 &
PID=$!; PIDS+=("$PID")
wait_for "http://localhost:$WEB_PORT" "$PID" "$WORK/web.log"

echo "==> Exporting the mobile app for web"
(cd apps/mobile && EXPO_PUBLIC_E2E_MODE=1 EXPO_PUBLIC_E2E_TEST_TOKEN="$TOKEN" \
  EXPO_PUBLIC_E2E_TEST_USER_JSON="{\"id\":\"$USER_ID\",\"email\":\"jordan.reyes@example.com\"}" \
  EXPO_PUBLIC_API_URL="http://localhost:$API_PORT" \
  npx expo export --platform web --output-dir "$WORK/mobile" --clear) >"$WORK/mobile-build.log" 2>&1 \
  || { tail -30 "$WORK/mobile-build.log" >&2; exit 1; }
python3 -m http.server "$MOBILE_PORT" --bind 127.0.0.1 --directory "$WORK/mobile" >"$WORK/mobile.log" 2>&1 &
PID=$!; PIDS+=("$PID")
wait_for "http://localhost:$MOBILE_PORT" "$PID" "$WORK/mobile.log"

echo "==> Capturing"
(cd apps/web && README_SCREENSHOTS_DIR="$WORK/png" README_SEED_FILE="$WORK/seed.json" \
  README_SECRET_KEY="$SECRET" README_API_URL="http://localhost:$API_PORT" \
  README_WEB_URL="http://localhost:$WEB_PORT" README_MOBILE_URL="http://localhost:$MOBILE_PORT" \
  pnpm exec playwright test --project=readme --reporter=list)

echo "==> Writing WebP to docs/screenshots/"
node scripts/readme-screenshots/webp.mjs "$WORK/png" "$OUT_DIR"
