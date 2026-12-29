#!/usr/bin/env bash
# 本番と同じイメージで負荷試験をする。使い方は docs/operations/load-test.md
#   scripts/load-test.sh [--users 50] [--minutes 15] [--submissions 10.7] [--tests 32]
# submissions と tests は、1 分あたりの提出とコードテストの数
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

users=50 minutes=15 submissions=10.7 tests=32
while [ $# -gt 0 ]; do
  [[ ${2:-} =~ ^[0-9]+(\.[0-9]+)?$ ]] || die "Expected a number after $1"
  case $1 in
    --users) users=$2 ;;
    --minutes) minutes=$2 ;;
    --submissions) submissions=$2 ;;
    --tests) tests=$2 ;;
    *) die "Unknown option: $1" ;;
  esac
  shift 2
done
[[ $users =~ ^[0-9]+$ ]] || die "--users must be an integer"

# 同じサーバーの CPU とメモリを使うため、開催中は動かさない
if [ -n "$(docker compose ps --quiet db 2>/dev/null)" ] && [ -n "$(active_contests '3 hours')" ]; then
  die "A contest is running or starts within 3 hours"
fi

SUBMISSION_CONCURRENCY=$(env_value SUBMISSION_CONCURRENCY 1)
TEST_CONCURRENCY=$(env_value TEST_CONCURRENCY 1)
EXECUTION_BACKEND=$(env_value EXECUTION_BACKEND docker)
MODAL_TOKEN_ID=$(env_value MODAL_TOKEN_ID)
MODAL_TOKEN_SECRET=$(env_value MODAL_TOKEN_SECRET)
IMAGE_REGISTRY=$(env_value IMAGE_REGISTRY ghcr.io/tsg-ut/esolang-battle-2)
# この後の docker compose はすべて、本番とは別のプロジェクトを操作する
export COMPOSE_PROJECT_NAME=esolang-battle-2-load
export COMPOSE_FILE=docker-compose.yml:docker-compose.load-test.yml
export COMPOSE_ENV_FILES=/dev/null
export SUBMISSION_CONCURRENCY TEST_CONCURRENCY IMAGE_REGISTRY
export EXECUTION_BACKEND MODAL_TOKEN_ID MODAL_TOKEN_SECRET
export POSTGRES_USER=postgres POSTGRES_PASSWORD=password POSTGRES_DB=load
export DATABASE_URL_INTERNAL=postgresql://postgres:password@db:5432/load REDIS_HOST_INTERNAL=redis
export ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=load-test-only
export NEXTAUTH_URL=http://web:3000 NEXTAUTH_SECRET=load-test-only
export SLACK_CLIENT_ID=none SLACK_CLIENT_SECRET=none

echo "Backend: $EXECUTION_BACKEND (concurrency per worker: submission $SUBMISSION_CONCURRENCY, test $TEST_CONCURRENCY)"
if [ "$EXECUTION_BACKEND" = docker ]; then
  for image in esolang/python3 esolang/cpp-gcc; do
    docker image inspect "$image" >/dev/null 2>&1 || docker pull --quiet "$image"
  done
fi

trap 'docker compose down --volumes >/dev/null 2>&1' EXIT
docker compose up --detach --no-build --wait db redis
docker compose run --rm --no-deps migration >/dev/null
docker compose up --detach --no-build --no-deps --wait web worker worker2
sql <<SQL
INSERT INTO "User" (id, name, "updatedAt") SELECT 'load-' || n, 'load-' || n, now() FROM generate_series(1, $users) n;
INSERT INTO "ApiToken" (id, token, "userId") SELECT id, id, id FROM "User" WHERE id LIKE 'load-%';
INSERT INTO "Language" (id, name, description, "dockerImageId") VALUES (1, 'python', '', 'esolang/python3'), (2, 'cpp', '', 'esolang/cpp-gcc');
INSERT INTO "Contest" (id, name, "startAt", "endAt") VALUES (1, 'load', (now() AT TIME ZONE 'utc') - interval '1 minute', (now() AT TIME ZONE 'utc') + interval '1 day');
INSERT INTO "Team" (id, name, color, "contestId") VALUES (1, 'red', '#ff0000', 1), (2, 'blue', '#0000ff', 1);
INSERT INTO "TeamMember" ("teamId", "contestId", "userId") SELECT 1 + n % 2, 1, 'load-' || n FROM generate_series(1, $users) n;
INSERT INTO "Problem" (id, title, "problemStatement", "contestId", "checkerName") VALUES (1, 'echo', 'echo', 1, 'TRIM');
INSERT INTO "TestCase" (input, output, "isSample", "problemId") SELECT n::text::bytea, n::text::bytea, n = 1, 1 FROM generate_series(1, 6) n;
INSERT INTO "Board" ("contestId", type, config, state) VALUES (1, 'GRID',
  '{"width":2,"height":1,"mapping":{"1":"0_0","2":"1_0"},"cellInfo":{"0_0":{"label":"python","languageId":1},"1_0":{"label":"cpp","languageId":2}},"startingPositions":{"1":["0_0"],"2":["1_0"]}}', '{}');
SQL

echo "Running for $minutes minutes ($users users, per minute: $submissions submissions, $tests code tests)"
docker run --rm --network "${COMPOSE_PROJECT_NAME}_default" --volume "$PWD/scripts/load-test.mjs:/load-test.mjs:ro" \
  --env USERS="$users" --env MINUTES="$minutes" --env SUBMISSIONS="$submissions" --env TESTS="$tests" \
  "$IMAGE_REGISTRY/web:current" node /load-test.mjs

# 受け付けた提出がすべて判定されるまで待つ
for _ in $(seq 120); do
  [ "$(sql <<<"SELECT count(*) FROM \"Submission\" WHERE status = 'WJ'")" != 0 ] || break
  sleep 5
done
sql <<'SQL'
WITH m AS (
  SELECT kind, "timedOut",
    EXTRACT(EPOCH FROM "startedAt" - "queuedAt") AS wait,
    EXTRACT(EPOCH FROM "finishedAt" - "queuedAt") AS total
  FROM "ExecutionMetric" WHERE NOT failed
), r AS (
  SELECT 'P-1 提出の待ち時間' AS name, 10 AS target, percentile_cont(0.95) WITHIN GROUP (ORDER BY wait) AS value FROM m WHERE kind = 'SUBMISSION'
  UNION ALL SELECT 'P-2 提出から結果まで', 45, percentile_cont(0.95) WITHIN GROUP (ORDER BY total) FROM m WHERE kind = 'SUBMISSION' AND NOT "timedOut"
  UNION ALL SELECT 'P-3 コードテストの結果まで', 15, percentile_cont(0.95) WITHIN GROUP (ORDER BY total) FROM m WHERE kind = 'TEST' AND NOT "timedOut"
)
SELECT CASE WHEN value <= target THEN 'OK' ELSE 'NG' END || ' ' || name || ': 95% が ' || round(value::numeric, 1) || ' 秒以内 (目標 ' || target || ' 秒)' FROM r;
SELECT '提出の結果: ' || string_agg(status || ' ' || n, ', ') FROM (SELECT status::text, count(*) AS n FROM "Submission" GROUP BY status ORDER BY n DESC) s;
SELECT 'NG 判定できなかった提出 (WJ か IE) があります' WHERE EXISTS (SELECT FROM "Submission" WHERE status IN ('WJ', 'IE'));
SQL
