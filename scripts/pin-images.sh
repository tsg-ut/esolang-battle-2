#!/usr/bin/env bash
# 言語のイメージの版を固定する。使い方は docs/operations/execution-backend.md
#   scripts/pin-images.sh            固定する内容を表示する。何も変えない
#   scripts/pin-images.sh --apply    固定する
#   scripts/pin-images.sh --update   固定済みの言語も、今のタグの版に上げる (--apply と組み合わせる)
# --force: 開催の 24 時間前から終了までの間でも実行する
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

options=() apply=false force=false
for arg in "$@"; do
  case $arg in
    --apply) apply=true options+=("$arg") ;;
    --update) options+=("$arg") ;;
    --force) force=true ;;
    *) die "Unknown option: $arg" ;;
  esac
done

if $apply; then
  contests=$(active_contests '24 hours')
  if [ -n "$contests" ] && ! $force; then
    die "A contest is running or starts within 24 hours: $contests"
  fi
  scripts/backup.sh
fi
docker compose exec -T worker node dist/pin-images.js "${options[@]}" </dev/null
$apply || echo "固定するには --apply を付けて実行します"
