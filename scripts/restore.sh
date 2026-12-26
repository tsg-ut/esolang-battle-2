#!/usr/bin/env bash
# バックアップから DB を戻す。使い方は docs/operations/backup.md
#   scripts/restore.sh --check [ファイル]   復元できるかだけを試す。動いている DB は変えない
#   scripts/restore.sh --replace ファイル   動いている DB と入れ替える。今の DB は名前を変えて残す
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

mode=${1:-}
file=${2:-}
if [ "$mode" = --check ] && [ -z "$file" ]; then
  file=$(find "$(env_value BACKUP_DIR backups)" -name 'esolang-*.dump' | sort | tail -n 1)
fi
[[ $mode = --check || $mode = --replace ]] || die "Usage: scripts/restore.sh --check [file] | --replace file"
[ -f "$file" ] || die "Backup file not found: $file"

# exec は標準入力を読むため、後の確認の入力を渡さない
database=$(docker compose exec -T db printenv POSTGRES_DB </dev/null)
work="${database}_restore"

drop_work() {
  sql postgres <<<"DROP DATABASE IF EXISTS \"$work\" WITH (FORCE)"
}

start_apps() {
  docker compose up --detach --no-build --no-deps --wait web worker worker2
}

count_rows() {
  sql "$1" <<'SQL'
SELECT 'users ' || (SELECT count(*) FROM "User")
  || ', contests ' || (SELECT count(*) FROM "Contest")
  || ', submissions ' || (SELECT count(*) FROM "Submission")
  || ', last submission ' || coalesce((SELECT max("submittedAt")::text || ' UTC' FROM "Submission"), '-');
SQL
}

# 動いている DB を止める前に、別の名前の DB で復元を終える
trap drop_work EXIT
drop_work
sql postgres <<<"CREATE DATABASE \"$work\""
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" --exit-on-error --no-owner --dbname "$1"' \
  sh "$work" <"$file"
echo "Backup:  $(count_rows "$work")"
echo "Current: $(count_rows "$database" 2>/dev/null || echo 'not readable')"
if [ "$mode" = --check ]; then
  echo "OK: $file can be restored"
  exit 0
fi

read -r -p "Replace the current database with this backup? Type 'restore': " answer
[ "$answer" = restore ] || die "Cancelled"

old="${database}_before_$(date -u +%Y%m%d_%H%M%S)"
# 入れ替えに失敗したら、元の DB のまま再開する
trap 'drop_work; start_apps' EXIT
docker compose stop web worker worker2
sql postgres <<SQL
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('$database', '$work') \g /dev/null
BEGIN;
ALTER DATABASE "$database" RENAME TO "$old";
ALTER DATABASE "$work" RENAME TO "$database";
COMMIT;
SQL
trap - EXIT
# バックアップが前の版のものでも、今のコードで動くようにする
docker compose run --rm --no-deps migration
start_apps
echo "Restored from $file. The previous database is kept as $old."
