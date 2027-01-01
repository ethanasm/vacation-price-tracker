#!/usr/bin/env bash
# Keep the newest N dumps that deploys made in a directory and delete the rest.
# Only touches files named pre-migrate-<commit>[-<run>].dump directly inside it.
# A copy made by hand with `pnpm prod:db:backup` is named by its time instead,
# so it stays until the nightly backup's own limit.
#
#   scripts/prune-pre-migrate-backups.sh <dir> <keep>
set -euo pipefail

DIR="${1:?usage: prune-pre-migrate-backups.sh <dir> <keep>}"
KEEP="${2:?usage: prune-pre-migrate-backups.sh <dir> <keep>}"

[[ "$KEEP" =~ ^[1-9][0-9]{0,3}$ ]] || { echo "keep must be a whole number from 1 to 9999, got: $KEEP" >&2; exit 1; }
[ -d "$DIR" ] || { echo "not a directory: $DIR" >&2; exit 1; }

shopt -s nullglob
dumps=()
for file in "$DIR"/pre-migrate-*.dump; do
  [[ "${file##*/}" =~ ^pre-migrate-[0-9a-f]{40}(-[0-9-]+)?\.dump$ ]] && dumps+=("$file")
done
if [ "${#dumps[@]}" -le "$KEEP" ]; then
  echo "${#dumps[@]} dump(s) from deploys, keeping up to $KEEP: nothing to delete"
  exit 0
fi

# The pattern above allows no newlines in a name.
ls -1td -- "${dumps[@]}" | tail -n "+$((KEEP + 1))" | while IFS= read -r file; do
  rm -- "$file"
  echo "deleted $file"
done
