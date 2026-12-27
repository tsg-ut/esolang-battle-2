# 開催の手順

## 1 週間前

- 管理画面で、非公開のコンテスト、問題、テストケース、チーム、盤面を作る
- 管理者で模範解答を提出し、`AC` になることと、判定にかかる時間を確かめる。60 秒を超えるなら、ケースを減らす
- 判定時間と人数から、[並列数で足りるか](../non-functional-requirements.md#4-並列で足りるかの判断)を計算する
- [実行先](execution-backend.md)を確かめる。外部の人が参加するなら `modal` にする
- `scripts/pin-images.sh` で「変更する」が出ないことを確かめる。出たら、[言語のイメージの版を固定する](execution-backend.md#言語のイメージの版を固定する)
- `modal` のとき: 今月の使用額と、かかる費用の[見積もり](../research/execution-platforms.md#費用の見積もり)の合計が、支出の上限に収まることを確かめる。上限に達すると判定が止まる
- `modal` のとき: 1 時間に 3 USD を超えそうなら、`.env` の `MODAL_CONTEST_HOURLY_ALERT_USD` を上げる。[通知の基準](monitoring.md#modal-の使用額)は開催中に自動で上がるため、普通の開催では変えなくてよい
- `modal` のとき: 出題する言語をすべて 1 回ずつコードテストで動かす。動かない言語は出題しない
- `docker` のとき: 使う言語のイメージを、サーバーに取得しておく。取得していないと、最初の提出に時間がかかる

  ```sh
  docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qAt' \
    <<<'SELECT DISTINCT "dockerImageId" FROM "Language"' | xargs -n 1 docker pull
  ```

- 大きな開催では、[負荷試験](load-test.md)と `scripts/restore.sh --check` を実行する

## 前日まで

- 必要なデプロイを終える。24 時間前からは、急ぐ修正以外をデプロイしない
- `scripts/monitor.sh --test` で、通知が届くことを確かめる
- 対応する人を決める

## 開始前

- コンテストを公開にする。開始時刻までは、問題と盤面は見えない
- 参加者のチームを登録する。チームに所属していない人の提出は、判定はするが盤面に反映しない
- `docker compose ps` で、すべて `healthy` になっていることを確かめる

## 開催中

- 通知を見られるようにしておく。異常があれば、[障害対応](incident.md)を見る
- 問題文やテストケースを直したら、影響する提出を管理画面から再判定する。盤面には自動で反映される

## 終了後

- 判定待ちの提出がなくなり、盤面が確定したことを確かめる
- `scripts/backup.sh` でバックアップを取る
- [待ち時間と実行時間を集計](execution-metrics.md)し、想定する負荷を更新する
