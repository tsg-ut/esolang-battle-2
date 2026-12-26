#!/usr/bin/env bash
# DB のバックアップを取る。使い方は docs/operations/backup.md
#   scripts/backup.sh           すぐに取る
#   scripts/backup.sh --if-due  前回から 1 日 (開催中は 1 時間) たっていれば取る。cron から呼ぶ
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

backup_dir=$(env_value BACKUP_DIR backups)
keep_days=$(env_value BACKUP_KEEP_DAYS 14)
[[ $keep_days =~ ^[1-9][0-9]*$ ]] || die "BACKUP_KEEP_DAYS must be a positive integer"

# パスワードのハッシュとメールアドレスを含むため、ほかの利用者に読ませない
umask 077
mkdir -p "$backup_dir"
exec 9>"$backup_dir/.lock"
flock -n 9 || die "Another backup is running"

if [ "${1:-}" = --if-due ]; then
  interval=$((24 * 60))
  [ -z "$(active_contests '0 hours')" ] || interval=60
  # cron の実行のずれで 1 回分遅れないように、5 分早めに取る
  recent=$(find "$backup_dir" -name 'esolang-*.dump' -mmin "-$((interval - 5))" -print -quit)
  [ -z "$recent" ] || exit 0
elif [ $# -gt 0 ]; then
  die "Unknown option: $1"
fi

file="$backup_dir/esolang-$(date -u +%Y%m%dT%H%M%SZ).dump"
trap 'rm -f "$file.partial"' EXIT
docker compose exec -T db sh -c 'pg_dump --format custom -U "$POSTGRES_USER" "$POSTGRES_DB"' >"$file.partial"
# 途中で切れたファイルを、正しいバックアップとして残さない
docker compose exec -T db pg_restore --file /dev/null <"$file.partial"
mv "$file.partial" "$file"
echo "Backup: $file ($(du -h "$file" | cut -f1))"

find "$backup_dir" -name 'esolang-*.dump' -mtime "+$keep_days" -print -delete
