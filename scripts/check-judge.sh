#!/usr/bin/env bash
# 判定済みの提出をもう一度実行し、記録と同じ結果になるかを調べる。DB は変更しない
# 使い方は docs/operations/execution-backend.md
#   scripts/check-judge.sh [--contest ID] [--limit 件数] [言語...]
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

contests=$(active_contests '1 hour')
[ -z "$contests" ] || die "A contest is running or starts within an hour: $contests"
docker compose exec -T worker node dist/check-judge.js "$@" </dev/null
