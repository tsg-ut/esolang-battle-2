# scripts/*.sh で共通の処理。リポジトリのディレクトリに移動してから読み込む
# shellcheck shell=bash

die() {
  echo "Error: $*" >&2
  exit 1
}

# .env の値を読む。同じ名前の環境変数があれば優先する。.env をシェルとして実行しない
env_value() {
  local name=$1 default=${2:-} value
  if [ -n "${!name:-}" ]; then
    printf '%s' "${!name}"
    return
  fi
  value=$(sed -nE "s/^[[:space:]]*$name=(\"([^\"]*)\"|'([^']*)'|([^#[:space:]]*)).*/\2\3\4/p" .env 2>/dev/null | tail -n 1)
  printf '%s' "${value:-$default}"
}

# 標準入力の SQL を実行し、結果だけを出力する。引数は接続先の DB (省略するとアプリの DB)
sql() {
  docker compose exec -T db sh -c \
    'psql -U "$POSTGRES_USER" -d "${1:-$POSTGRES_DB}" -v ON_ERROR_STOP=1 -qAt' sh "$@"
}

# 指定した時間 (例: '24 hours') 以内に始まるか、開催中のコンテストの名前
active_contests() {
  sql <<SQL
SELECT name FROM "Contest"
WHERE "startAt" <= (now() AT TIME ZONE 'utc') + interval '$1'
  AND "endAt" >= (now() AT TIME ZONE 'utc')
SQL
}
