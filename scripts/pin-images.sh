#!/usr/bin/env bash
# 言語のイメージの版を固定する、上げる、戻す。詳しくは docs/operations/execution-backend.md
#
#   scripts/pin-images.sh [言語...]                  まだ固定していない言語を、今の版に固定する
#   scripts/pin-images.sh --update [言語...]         固定済みの言語も、今の版に上げる
#   scripts/pin-images.sh --to <タグ|sha256:...> 言語 指定した版にする
#   scripts/pin-images.sh --revert 言語...           1 つ前の版に戻す
# ここまでは --apply を付けたときだけ変更する。付けなければ、変更する内容を表示する
#
#   scripts/pin-images.sh --list [言語...]           ID、名前、今の版
#   scripts/pin-images.sh --history 言語...          これまでの変更
#   scripts/pin-images.sh --tags 言語...             選べるタグ
#
# 言語は、ID、名前、イメージ名 (python3 など) で指定する。省略すると、すべての言語
# --force: 開催の 24 時間前から終了までの間でも変更する
# 変更できない言語が 1 つでもあれば、終了コードが 1 になる
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

options=() apply=false force=false
for arg in "$@"; do
  case $arg in
    --help | -h)
      sed -n '2,/^set /{/^#/s/^# \{0,1\}//p}' "$0"
      exit 0
      ;;
    --force) force=true ;;
    --apply) apply=true options+=("$arg") ;;
    *) options+=("$arg") ;;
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
