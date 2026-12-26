#!/usr/bin/env bash
# 異常を Slack に通知する。cron で 1 分ごとに呼ぶ。使い方は docs/operations/monitoring.md
#   scripts/monitor.sh         確認して、異常と復旧を通知する
#   scripts/monitor.sh --test  通知が届くかを試す
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh

webhook_url=$(env_value SLACK_WEBHOOK_URL)
site_url=$(env_value NEXTAUTH_URL http://localhost:3000)
site_url=${site_url%/}
backup_dir=$(env_value BACKUP_DIR backups)
state_dir=.monitor
# 続いている異常を、もう一度通知するまでの時間
REMIND_SECONDS=3600
WAIT_MINUTES=3
DISK_USED_PERCENT=80

[ -n "$webhook_url" ] || die "SLACK_WEBHOOK_URL is not set in .env"

# message には、固定の文と数字だけを入れる (JSON と Slack の記法をエスケープしないため)
send() {
  # URL が鍵なので、プロセスの一覧に出ないように引数では渡さない
  printf '{"text":"%s\\n%s"}' "$1" "$site_url" |
    curl --silent --show-error --fail --max-time 10 --output /dev/null \
      --header 'Content-Type: application/json' --data-binary @- \
      --config <(printf 'url = "%s"\n' "$webhook_url")
}

if [ "${1:-}" = --test ]; then
  send ':white_check_mark: 通知のテストです'
  echo "Sent"
  exit 0
fi

mkdir -p "$state_dir"
exec 9>"$state_dir/.lock"
flock -n 9 || exit 0
now=$(date +%s)

# 状態のファイルには「続けて失敗した回数」と「最後に通知した時刻」を書く
bad() {
  local name=$1 threshold=$2 message=$3 count=0 notified=0
  [ ! -f "$state_dir/$name" ] || read -r count notified <"$state_dir/$name"
  count=$((count + 1))
  if [ "$count" -ge "$threshold" ] && [ $((now - notified)) -ge "$REMIND_SECONDS" ]; then
    # 送れなかったときは、次の実行でもう一度送る
    if send ":rotating_light: $message"; then notified=$now; fi
  fi
  echo "$count $notified" >"$state_dir/$name"
}

good() {
  local name=$1 message=$2 notified
  [ -f "$state_dir/$name" ] || return 0
  read -r _ notified <"$state_dir/$name"
  if [ "$notified" -gt 0 ]; then
    send ":white_check_mark: 復旧: $message" || return 0
  fi
  rm "$state_dir/$name"
}

# --- Web ---
# 利用者と同じ URL で、プロキシも含めて確認する
if curl --silent --fail --max-time 10 --output /dev/null "$(env_value HEALTH_URL "$site_url/api/health")"; then
  good web 'Web が応答しています'
else
  # デプロイ中の短い停止では通知しない
  bad web 2 'Web が応答しません'
fi

# --- worker ---
for worker in worker worker2; do
  container=$(docker compose ps --all --quiet "$worker" 2>/dev/null || true)
  health=$([ -z "$container" ] || docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' "$container" 2>/dev/null || true)
  if [ "$health" = 'running healthy' ]; then
    good "$worker" "$worker が動いています"
  else
    # デプロイでは、実行中の判定を最大 160 秒待ってから止まる
    bad "$worker" 4 "$worker が動いていません"
  fi
done

# --- 判定待ちと IE ---
# 開催の状態と、24 時間以内の提出だけを見る。過去の提出の再判定では通知しない
if stats=$(sql 2>/dev/null <<SQL
WITH recent AS (
  SELECT id, status, "submittedAt" FROM "Submission"
  WHERE "submittedAt" >= (now() AT TIME ZONE 'utc') - interval '24 hours'
)
SELECT
  (SELECT count(*) FROM recent WHERE status = 'WJ'
    AND "submittedAt" < (now() AT TIME ZONE 'utc') - interval '$WAIT_MINUTES minutes'),
  (SELECT count(*) FROM recent WHERE status = 'WJ'),
  (SELECT count(*) FROM "Contest" WHERE "endAt" >= (now() AT TIME ZONE 'utc')
    AND "startAt" < (now() AT TIME ZONE 'utc') - interval '30 minutes'),
  (SELECT coalesce(string_agg(id::text, ' ' ORDER BY id), '') FROM recent WHERE status = 'IE');
SQL
); then
  good db 'DB に接続できます'
  IFS='|' read -r waiting pending running internal_errors <<<"$stats"

  if [ "$waiting" -gt 0 ]; then
    bad queue 1 "提出から $WAIT_MINUTES 分以上たっても判定が終わらない提出が $waiting 件あります (判定待ちは全部で $pending 件)"
  else
    good queue "$WAIT_MINUTES 分以上待っている提出はありません"
  fi

  # 同じ提出の IE は 1 回だけ通知する。再判定で IE でなくなった提出は忘れる
  touch "$state_dir/ie"
  new=$(comm -13 <(sort "$state_dir/ie") <(tr ' ' '\n' <<<"$internal_errors" | sed '/^$/d' | sort) | sort -n)
  if [ -z "$new" ] || send ":rotating_light: 判定できなかった提出 (IE) が $(wc -l <<<"$new") 件あります: $(head -n 10 <<<"$new" | sed 's/^/#/' | paste -sd ' ')"; then
    tr ' ' '\n' <<<"$internal_errors" | sed '/^$/d' >"$state_dir/ie"
  fi
else
  running=0
  bad db 2 'DB に接続できません'
fi

# --- ディスク ---
docker_root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)
used=$(df -P . ${docker_root:+"$docker_root"} 2>/dev/null | awk 'NR > 1 { sub("%", "", $5); if ($5 + 0 > max) max = $5 + 0 } END { print max + 0 }')
if [ "$used" -ge "$DISK_USED_PERCENT" ]; then
  bad disk 1 "ディスクの使用率が $used% です"
else
  good disk "ディスクの使用率が $used% に下がりました"
fi

# --- バックアップ ---
max_age=$((26 * 60))
[ "$running" -eq 0 ] || max_age=$((2 * 60))
if [ -n "$(find "$backup_dir" -name 'esolang-*.dump' -mmin "-$max_age" -print -quit 2>/dev/null)" ]; then
  good backup 'バックアップが取れています'
else
  bad backup 1 "直近 $((max_age / 60)) 時間のバックアップがありません"
fi
