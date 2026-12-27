# デプロイと切り戻し

`main` にマージすると、CI がテストに合格した後でイメージを作り、GitHub Container Registry に公開します。サーバーではビルドせず、そのイメージに入れ替えます。

コマンドは、サーバーのリポジトリのディレクトリで実行します。Docker の操作に `sudo` が必要なサーバーでは、`scripts/` のコマンドにも `sudo` を付けます。

## 最初の 1 回だけ行うこと

1. イメージを取得できるようにします。どちらかを選びます
   - GitHub の Packages で、`esolang-battle-2/web`、`worker`、`migration` の公開範囲を Public にする。リポジトリが公開されていて、イメージに秘密情報を含まないため、こちらを勧めます
   - `read:packages` の権限を持つトークンで `docker login ghcr.io` を実行する
2. [バックアップ](backup.md)と[通知](monitoring.md)の cron を設定します
3. 判定待ちの提出がないときに、最初のデプロイをします

最初のデプロイの直後に切り戻すと、サーバーでビルドした前のイメージに戻ります。前のイメージには `/api/health` がないため、healthcheck に失敗した警告が出ますが、動作には影響しません。

## デプロイする

開催の 24 時間前から終了までは、急ぐ修正以外をデプロイしません。スクリプトも止まります。

```sh
git pull
scripts/deploy.sh
```

CI のイメージの公開が終わっていないと、取得に失敗して止まります。何も変わらないため、[Actions](https://github.com/tsg-ut/esolang-battle-2/actions) の `publish` が終わってから、もう一度実行します。

スクリプトは次の順に進みます。

1. 新しいイメージを取得し、DB のバックアップを取る
2. DB のマイグレーションを実行する
3. 新しい Web を外に公開せずに起動し、DB と Redis に接続できることを確かめる
4. Web を入れ替える。停止は数秒です
5. worker を 1 台ずつ入れ替える。実行中の判定が終わるまで、1 台につき最大 160 秒待つ

途中で失敗したら、前の版に自動で戻ります。その後、画面で次を確かめます。

- 盤面と提出一覧が表示される
- テスト用の非公開のコンテストに、管理者で提出して `AC` になる

急ぐ修正は `scripts/deploy.sh --force` で、開催中でもデプロイできます。

## 前の版に戻す

```sh
scripts/deploy.sh --rollback
```

- 1 つ前の版に戻ります。もう一度実行すると、新しい版に戻ります
- DB は戻しません。DB の変更は、前の版のコードでも動くものに限っているためです (要件 D-6)
- `docker-compose.yml` も戻しません。その変更が原因のときは、`git checkout <前のコミット>` をしてから `scripts/deploy.sh --force` を実行します
- それより前の版にするときは、`scripts/deploy.sh <コミット>` を実行します

## CI を使えないとき

GitHub が止まっているときは、サーバーでビルドします。

```sh
docker compose build
docker compose up --detach
```
