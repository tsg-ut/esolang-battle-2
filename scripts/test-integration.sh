#!/bin/sh
# 専用の DB と Redis を起動して結合テストを実行する。引数は vitest に渡す
set -eu
cd "$(dirname "$0")/.."

export DATABASE_URL='postgresql://postgres:password@127.0.0.1:55432/esolang_test'
export REDIS_URL='redis://127.0.0.1:56379'
export NEXTAUTH_SECRET='test'

compose='docker compose -f docker-compose.test.yml'
trap '$compose down --volumes >/dev/null 2>&1' EXIT
$compose up --detach --wait

# worker が判定に使う言語のイメージ
docker image inspect esolang/python3:latest >/dev/null 2>&1 || docker pull --quiet esolang/python3:latest

pnpm run build:common
pnpm run build:db
pnpm run build:worker
(cd packages/db && pnpm exec prisma migrate deploy)

pnpm exec vitest run --project integration "$@"
