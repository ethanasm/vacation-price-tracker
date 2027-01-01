# Postgres backups (prod)

Nightly dump of the production database, kept at most 30 days, with a copy off
the host. Script: `scripts/backup-postgres.mjs`, run as
`pnpm prod:db:backup:nightly`.

**Status: installed** on the production server since 2026-12-29, at 08:30 UTC.
A wrapper there (`/home/deploy-vpt/bin/vpt-backup.sh`, in that account's crontab)
runs this script with 14 days kept locally, then copies the dump to a private
Google Cloud Storage bucket that deletes files at 29 days. Don't add the cron
line below on that server too. So the
script's own log line `off-box copy SKIPPED` is expected there. The deploy
workflow also takes a `backups/pre-migrate-<sha>-<run>.dump` before each migration.
Keep the bucket's soft delete off: it holds deleted files for 7 more days by
default, which would break the 30-day promise.

When production moves to another host, install it there (below) and replace the
old host's cron line with a daily delete of dumps past 29 days, because this
script is also what removes them.

## What a run does

1. `pg_dump --format=custom` of the `vacation_tracker` database from the running
   `db` container (compose project `vpt-prod`) into
   `backups/vpt-prod-<UTC stamp>.dump`, e.g. `vpt-prod-20261212T073000Z.dump`.
   It writes to a `.partial` file first and checks the archive header, so a
   failed run never leaves a file that looks like a good backup.
2. Copies the dump to an S3-compatible bucket if `BACKUP_S3_*` is set in
   `.env.prod`. If it is not set, the log says
   `off-box copy SKIPPED: BACKUP_S3_* is not set` and the run still succeeds.
3. Deletes dumps older than `BACKUP_RETENTION_DAYS` (default 30): local nightly
   dumps, local `pre-migrate-*.dump` files, and the script's own objects in the
   bucket. Other files are never touched. Each healthy deploy also cuts the
   deploys' own dumps down to the newest 10 (repo variable
   `PRE_MIGRATE_BACKUPS_KEEP`), because every deploy adds a full copy. One
   made by hand with `pnpm prod:db:backup` is not counted or deleted there.

The privacy and account-deletion pages tell users that backups are deleted
after 30 days. Raising `BACKUP_RETENTION_DAYS`, or keeping dumps anywhere this
script does not prune, makes those pages wrong.

The wrapper on the production server also logs its result to Axiom with the
`AXIOM_TOKEN` from `.env.prod`, in `apps-prod` with `app` "vpt", `service`
"vpt-backup" and `env` "production": `backup.ok` (info, `duration_ms`, `bytes`)
once the dump is made, checked and copied to the bucket, or `backup.failed`
(error, `exit`). The daily health check's `backup` check fails unless the newest
result in the last 24 hours is `backup.ok`, so a failed backup, one that never
ran and one whose line didn't arrive all show. It says "unknown" when
`AXIOM_QUERY_TOKEN` is unset or Axiom can't be read. Run by hand, the script
counts too, so a missing run can go unnoticed for the night after. When only
deleting old dumps failed, the new dump is still copied to the bucket and the
run is logged as failed. The repo's script logs nothing to Axiom: a new host
needs the same lines, or that check fails every day. Details of a failed run are
in the cron line's log file (`/home/deploy-vpt/logs/vpt-backup.log` on the
current server).

Exit codes: `0` ok. `1` the dump failed. `2` the dump is on disk but the
off-box copy failed or is half-configured. `3` only pruning failed.

Worst case loss is 24 hours of data (one day of price snapshots and any trips
or chat created since the last run).

## Install (once, on the prod host)

1. **Bucket (optional but recommended).** A dump that lives only on the host is
   lost with the host. Create a private bucket (Cloudflare R2, Backblaze B2, AWS
   S3) and an access key limited to that bucket, with read, write, list and
   delete.
2. **Config.** In `/opt/vacation-price-tracker/.env.prod`, fill in the
   `BACKUP_S3_*` block copied from `.env.prod.example`. Leave all of it blank to
   run local-only.
3. **Cron.** `crontab -e` as the user that owns the checkout and can run
   `docker` (the deploy runner's user):

   ```cron
   # 07:30 UTC nightly; pick a time clear of the runs at 5, 6 and 9 AM and 3 PM Pacific
   30 7 * * * cd /opt/vacation-price-tracker && /usr/bin/flock -n /tmp/vpt-backup.lock node scripts/backup-postgres.mjs >> /var/log/vpt-backup.log 2>&1
   ```

   Cron runs with a minimal `PATH`. If `node` or `docker` is not found, use
   absolute paths (`command -v node`, `command -v docker`) or add a `PATH=` line
   at the top of the crontab. Create the log file first if the user cannot write
   to `/var/log`: `sudo touch /var/log/vpt-backup.log && sudo chown "$USER" /var/log/vpt-backup.log`.
   Check that cron runs with `systemctl status cron`.
4. **Prove it works.** Run it once by hand and read the output:

   ```bash
   cd /opt/vacation-price-tracker && pnpm prod:db:backup:nightly; echo "exit $?"
   ```

   Expect `dump written: ...`, then either `off-box copy uploaded: ...` or the
   `SKIPPED` line, then `done`, and `exit 0`. Then do the restore check below
   once, so the first real restore is not the first attempt.

## Restore

Pick the dump (`ls -lt backups/`, or download one from the bucket into
`backups/`). All commands run from `/opt/vacation-price-tracker`.

**Check a dump without touching live data** (restores into a scratch database):

```bash
DC="docker compose --env-file .env.prod -f infra/docker-compose.prod.yml"
$DC exec -T db createdb -U postgres restore_check
$DC exec -T db pg_restore --no-owner --no-acl -U postgres -d restore_check < backups/vpt-prod-<stamp>.dump
$DC exec -T db psql -U postgres -d restore_check -c "SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM trips) AS trips, (SELECT max(created_at) FROM price_snapshots) AS newest_snapshot"
$DC exec -T db dropdb -U postgres restore_check
```

**Restore over production** (replaces everything in `vacation_tracker`):

```bash
DC="docker compose --env-file .env.prod -f infra/docker-compose.prod.yml"
pnpm prod:db:backup                       # keep a copy of the current state first
$DC stop web api worker                   # nothing may write during the restore
$DC exec -T db pg_restore --clean --if-exists --no-owner --no-acl -U postgres -d vacation_tracker < backups/vpt-prod-<stamp>.dump
pnpm prod:db:migrate                      # the dump may be older than the code
pnpm prod:up
pnpm prod:health:ready
```

Afterwards, open the app and check that a trip shows its price history.

Accounts deleted after the dump was taken come back when it is restored. Before
bringing `web` up, delete them again (the `users.delete.ok` log events in Axiom
list the account IDs deleted in the window).

## Not covered

- **Redis** (sign-in sessions, rate-limit and quota counters). Lost with the
  host: everyone signs in again and counters restart.
- **Temporal's own databases** in the same Postgres container. The worker
  recreates its schedule on startup, and the next daily run reads trips from
  `vacation_tracker`.
- **`.env.prod`.** Keep a copy of the secrets somewhere other than the host.
