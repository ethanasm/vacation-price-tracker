#!/usr/bin/env bash
# VPT's baseline run (V01 to V03, V19, V21, V23 to V25) on a throwaway stack: real Postgres, Redis, Temporal,
# API and worker, with SearchApi, Groq, Resend and Expo replaced by local stand-ins.
#
#   scripts/baseline/run.sh                       # must pass
#   scripts/baseline/run.sh --break stay-total    # must fail: the hotel answers $100 too much
#   scripts/baseline/run.sh --break duplicate-job # must fail: a second check is saved twice
#   scripts/baseline/run.sh --out scripts/baseline/out/a.json # also write what was seen
#   SEARCHAPI_KEY=... scripts/baseline/run.sh --live 30 --out scripts/baseline/out/live.json
#                                                 # PAID: real prices for one trip of each kind, 30 searches at most
#
# Needs Postgres' own programs, redis-server, libfaketime (apt: faketime), docker and uv.
# Every run starts from an empty database and removes everything it started.
set -euo pipefail
caller=$PWD
root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d /tmp/vpt-baseline.XXXXXX)
temporal=vpt-baseline-$$
port() { python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])'; }
pg=$(port) temporal_port=$(port)
pg_bin=${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin | tail -1)}
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }

cleanup() {
  as_pg "$pg_bin/pg_ctl" -D "$work/pg" -m immediate stop >/dev/null 2>&1 || true
  redis-cli -s "$work/redis.sock" shutdown nosave >/dev/null 2>&1 || true
  docker rm -f "$temporal" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

[ "$(id -u)" = 0 ] && chown postgres "$work"
chmod 755 "$work"
as_pg "$pg_bin/initdb" -D "$work/pg" -U postgres -A trust -E UTF8 --no-locale >/dev/null
# Postgres dates the rows, so its clock has to be the run's clock. baseline.py moves it in this file.
echo "+0" > "$work/clock"
chmod 644 "$work/clock"
faketime_lib=$(ls /usr/lib/*/faketime/libfaketime.so.1 | head -1)
as_pg env LD_PRELOAD="$faketime_lib" FAKETIME_TIMESTAMP_FILE="$work/clock" FAKETIME_CACHE_DURATION=1 FAKETIME_DONT_FAKE_MONOTONIC=1 \
  "$pg_bin/pg_ctl" -D "$work/pg" -o "-p $pg -k $work -c fsync=off" -l "$work/pg.log" -w start >/dev/null
# A socket in the work folder, so this can never be somebody else's Redis.
redis-server --port 0 --unixsocket "$work/redis.sock" --save '' --daemonize yes >/dev/null
docker run -d --name "$temporal" -p "127.0.0.1:$temporal_port:7233" \
  temporalio/temporal:1.11.0 server start-dev --ip 0.0.0.0 --headless >/dev/null

cd "$root"
search_key=stub BASELINE_LIVE=
case " $* " in *" --live "*) search_key=${SEARCHAPI_KEY:?--live needs the real key} BASELINE_LIVE=1 ;; esac
# Set here, over anything in the shell or an .env file: only --live keeps a real key, SearchApi's.
export ENVIRONMENT=e2e SECRET_KEY=baseline-secret-key-that-is-long-enough GOOGLE_CLIENT_ID=x GOOGLE_CLIENT_SECRET=x
export RATE_LIMIT_PER_MINUTE=1000  # The scenarios take a minute here, not a day.
export DATABASE_URL="postgresql+asyncpg://postgres@127.0.0.1:$pg/postgres" REDIS_URL="unix://$work/redis.sock?db=0"
export TEMPORAL_ADDRESS="127.0.0.1:$temporal_port" TEMPORAL_TASK_QUEUE=baseline
export BASELINE_LIVE SEARCHAPI_KEY="$search_key" GROQ_API_KEY=stub RESEND_API_KEY=stub EMAIL_FROM=vpt@baseline.test EMAIL_PHYSICAL_ADDRESS=x
export AXIOM_TOKEN= AXIOM_DATASET= LANGFUSE_PUBLIC_KEY= LANGFUSE_SECRET_KEY= ADMIN_EMAILS= MOCK_PRICES=false BILLING_MODE=off
export COST_CAP_EXEMPT_EMAILS= FREE_ACCESS_EMAILS= AUTH_ALLOWED_EMAILS= AUTH_ALLOWED_DOMAINS= LOG_LEVEL=WARNING ACCESS_TOKEN_EXPIRE_MINUTES=10000
export USER_DAILY_USD_CAP=0.50 SEARCHAPI_DAILY_SEARCHES=320 SEARCHAPI_CHECK_RESERVE=100 MAX_TRIPS_PER_USER=10 MAX_USERS=25
export GROQ_MODEL=openai/gpt-oss-120b GROQ_DAILY_USD_LIMIT=0.50
export BASELINE_CLOCK="$work/clock" PYTHONPATH="$root/apps/api:$root/apps/worker"
uv run alembic upgrade head >"$work/migrate.log" 2>&1 || { tail -20 "$work/migrate.log"; exit 1; }
cd "$caller"
uv run --project "$root" --with time-machine==3.6.0 python "$root/scripts/baseline/baseline.py" "$@"
