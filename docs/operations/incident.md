# 障害対応

開催中は 15 分以内の復旧を目指します。原因を調べる前に、まず復旧させます。コマンドは、サーバーのリポジトリのディレクトリで実行します。

**`docker compose down --volumes` は実行しないでください。** DB が消えます。

## 最初に見ること

```sh
docker compose ps              # どれが止まっているか
docker compose logs --since 10m --tail 100 web worker worker2
df -h . && free -h
```

直前にデプロイしていれば、`scripts/deploy.sh --rollback` で前の版に戻します。

## Web が応答しない

1. `docker compose restart web`
2. 直らなければ、`docker compose ps` で `db` と `redis` を確かめ、止まっていれば `docker compose restart db redis` を実行する
3. サーバーの中から `curl http://127.0.0.1:3000/api/health` が成功するなら、プロキシかネットワークが原因

コンテナがなくなっているときは、`docker compose up --detach` で作り直します。

## 判定が進まない

1. `docker compose restart worker worker2`。受け付けた提出は失われず、止まっていた判定は数分以内にやり直す
2. worker が動いていて順番待ちなら、サーバーの空きメモリを確かめ、`.env` の `SUBMISSION_CONCURRENCY` を増やして `docker compose up --detach worker worker2` を実行する。1 件が最大 512MB を使う
3. 特定の提出だけが終わらないときは、その提出を管理画面から再判定する

## `IE` が出た

参加者の誤りではなく、運営側の問題で判定できなかった提出です。

1. `docker compose logs --since 30m worker worker2 | grep -A 5 failed` で原因を見る
   - `No such image`: `docker pull <イメージ>` を実行する
   - `Invalid JSON from judge script` など: チェッカーか集計のスクリプトを直す
   - Docker のエラー: ディスクとメモリの空きを確かめる
2. 直した後に、管理画面で `IE` の提出を選んで再判定する

## Modal の使用額が増えた

1. Modal の画面の Usage で、増えた時刻と、`esolang-battle-2` 以外のアプリがないかを見る
2. 開催中なら、[集計](execution-metrics.md)で提出とコードテストの数と、時間切れの割合を見る。参加者が多い、問題が重いなどの理由があれば、残りの枠で足りるかを確かめ、必要なら Modal の画面で支出の上限を上げる
3. 覚えのない使用なら、トークンが漏れたとみなす。Modal の画面でトークンを無効にして作り直し、`.env` を書き換えて `docker compose up --detach --no-build --no-deps worker worker2` を実行する。無効にしてから書き換えるまで、提出は失われずに待つ

支出の上限に達すると、判定は止まります。提出は `WJ` のまま待ち、上限を上げると続きから判定する作りですが、実際に上限に達した状態では試していません。`IE` になった提出があれば、再判定します。

## ディスクが足りない

大きな順に確かめます。

```sh
docker system df
du -sh backups
```

- 使っていないイメージ: `docker image prune` は名前のないイメージだけを消す。`docker image prune --all` は、使う言語のイメージと、切り戻し用の前の版も消すため使わない
- ビルドのキャッシュ: `docker builder prune --all` で消してよい。同じサーバーのほかのサービスも、次のビルドに時間がかかるだけで、動作には影響しない

## DB が壊れた、データを誤って消した

1. 誰が何をしたかは、管理画面の「Operation Logs」で確かめる
2. 今の状態を残すため、動くなら `scripts/backup.sh` を実行する
3. [復元](backup.md#復元する)する。バックアップより後の提出は失われるため、開催中は、盤面の再計算や再判定で直せないかを先に考える

## 盤面がおかしい

管理画面の盤面から再計算します。提出をもとに、最初から作り直します。

## 復旧した後

- 参加者に、影響のあった時間と、再提出が必要かどうかを知らせる
- 起きた時刻、影響、原因、対応を Issue に残す
