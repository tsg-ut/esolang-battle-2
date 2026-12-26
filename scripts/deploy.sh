#!/usr/bin/env bash
# CI で作ったイメージに入れ替える。使い方は docs/operations/deploy.md
#   scripts/deploy.sh [--force] [コミット]   省略すると、今チェックアウトしているコミット
#   scripts/deploy.sh --rollback             1 つ前の版に戻す
# --force: 開催の 24 時間前から終了までの間でも実行する
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

registry=$(env_value IMAGE_REGISTRY ghcr.io/tsg-ut/esolang-battle-2)
targets=(migration web worker)
force=false
rollback=false
commit=
for arg in "$@"; do
  case $arg in
    --force) force=true ;;
    --rollback) rollback=true ;;
    -*) die "Unknown option: $arg" ;;
    *) commit=$arg ;;
  esac
done

exec 9>/tmp/esolang-battle-2-deploy.lock
flock -n 9 || die "Another deploy is running"

image_id() {
  docker image inspect --format '{{.Id}}' "$1" 2>/dev/null || true
}

# 動いているコンテナのイメージ。このスクリプトを使う前にビルドしたイメージにも戻せるようにする
running_image() {
  local container
  container=$(docker compose ps --all --quiet "$1")
  [ -z "$container" ] || docker inspect --format '{{.Image}}' "$container"
}

# 引数のサービスを current のイメージで動かし、healthcheck に通るまで待つ
start() {
  docker compose up --detach --no-build --no-deps --wait --wait-timeout "$1" "${@:2}"
}

if $rollback; then
  for target in web worker; do
    [ -n "$(image_id "$registry/$target:previous")" ] || die "No previous version of $target"
  done
  for target in web worker; do
    current=$(image_id "$registry/$target:current")
    docker tag "$registry/$target:previous" "$registry/$target:current"
    [ -z "$current" ] || docker tag "$current" "$registry/$target:previous"
  done
  # Web を先に戻し、worker は実行中の判定を待つ時間を短くするため同時に入れ替える
  start 60 web || echo "Warning: web is not healthy" >&2
  start 60 worker worker2 || echo "Warning: workers are not healthy" >&2
  echo "Rolled back. The database was not changed."
  exit 0
fi

commit=$(git rev-parse --verify "${commit:-HEAD}^{commit}")
docker compose up --detach --no-build --wait db redis

if [ -n "$(sql <<<"SELECT to_regclass('\"Contest\"')")" ]; then
  contests=$(active_contests '24 hours')
  if [ -n "$contests" ] && ! $force; then
    die "A contest is running or starts within 24 hours. Use --force for an urgent fix: $contests"
  fi
fi

for target in "${targets[@]}"; do
  docker pull --quiet "$registry/$target:$commit"
done
old_web=$(running_image web)
old_worker=$(running_image worker)

scripts/backup.sh

for target in "${targets[@]}"; do
  docker tag "$registry/$target:$commit" "$registry/$target:current"
  docker rmi "$registry/$target:$commit" >/dev/null # 名前だけを消す
done

candidate=
restore_old_images() {
  echo "Deploy failed. Going back to the previous version." >&2
  [ -z "$candidate" ] || docker rm --force "$candidate" >/dev/null
  [ -z "$old_web" ] || docker tag "$old_web" "$registry/web:current"
  [ -z "$old_worker" ] || docker tag "$old_worker" "$registry/worker:current"
  [ -z "$old_web" ] || start 60 web || true
  [ -z "$old_worker" ] || start 60 worker worker2 || true
}
trap restore_old_images EXIT

docker compose run --rm --no-deps migration

# 今の Web を止める前に、新しい Web を外に公開せずに起動して確かめる
candidate=$(docker compose run --detach --no-deps web)
for _ in $(seq 30); do
  health=$(docker inspect --format '{{.State.Health.Status}}' "$candidate")
  [ "$health" = starting ] || break
  sleep 2
done
if [ "$health" != healthy ]; then
  docker logs --tail 30 "$candidate" >&2
  die "The new web is not healthy"
fi
docker rm --force "$candidate" >/dev/null
candidate=

start 60 web
# 片方は判定を続けられるように、1 台ずつ入れ替える
start 60 worker
start 60 worker2
trap - EXIT

# 1 つ前の版だけを残し、それより古い版は消す
keep_previous() {
  local tag="$registry/$1:previous" old=$2 older
  [ -n "$old" ] && [ "$old" != "$(image_id "$registry/$1:current")" ] || return 0
  older=$(image_id "$tag")
  docker tag "$old" "$tag"
  [ -z "$older" ] || [ "$older" = "$old" ] || docker rmi "$older" >/dev/null 2>&1 || true
}
keep_previous web "$old_web"
keep_previous worker "$old_worker"
echo "Deployed $commit"
