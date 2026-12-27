# 実行先の切り替え

参加者のプログラムとチェッカーを実行する場所を、`.env` の `EXECUTION_BACKEND` で選びます。提出、コードテスト、チェッカーのすべてに同じ場所を使います。

| 値                | 実行する場所                              | 向いている場面                   |
| ----------------- | ----------------------------------------- | -------------------------------- |
| `docker` (初期値) | worker と同じサーバーの Docker            | 開発、内部だけの開催             |
| `modal`           | 外部サービスの [Modal](https://modal.com) | 外部の人が参加する開催、重い問題 |

外部の人が参加するコンテストでは、必ず `modal` を使います。`docker` では、コンテナから抜けられるとサーバーを守れません。

**開催中には切り替えません。** 参加者によって判定の環境が変わるためです。

## Modal に切り替える

1. Modal の画面でトークンを作り、支出の上限を設定します
2. サーバーの `.env` に書きます。並列数は、Docker と違ってサーバーのメモリをほとんど使わないため、増やせます

   ```sh
   EXECUTION_BACKEND="modal"
   MODAL_TOKEN_ID="ak-..."
   MODAL_TOKEN_SECRET="as-..."
   SUBMISSION_CONCURRENCY="5"
   TEST_CONCURRENCY="5"
   ```

3. 判定待ちの提出がないときに、worker を作り直します

   ```sh
   docker compose up --detach --no-build --no-deps worker worker2
   docker compose logs --tail 5 worker   # backend: modal と出る
   ```

4. 非公開のコンテストに提出して、`AC` になることを確かめます

言語を初めて使うときは、Modal がイメージを取り込むため、数十秒から 1 分ほど余分にかかります。**開催の前日までに、出題する言語をすべて 1 回ずつコードテストで動かします。**

## Docker に戻す

`EXECUTION_BACKEND` を `docker` にし、`SUBMISSION_CONCURRENCY` と `TEST_CONCURRENCY` を元の値 (初期値は 1) に戻してから、上の 3 と同じコマンドを実行します。並列数を戻し忘れると、サーバーのメモリが足りなくなります。

言語のイメージを消していた場合は、先に `docker pull` で取り直します。

## Modal に接続できないとき

- 提出は `WJ` のまま待ち、30 秒ごとに試します。復旧すると、自動で続きから判定します。3 分以上続くと[通知](monitoring.md)が届きます
- コードテストはエラーになります
- 次を確かめます
  - `docker compose logs --tail 50 worker` に出る `Modal is unavailable` の内容
  - [Modal の稼働状況](https://status.modal.com)
  - トークンが無効になっていないか、支出の上限に達していないか

## 言語のイメージを更新するとき

Modal は、取り込んだイメージを名前ごとに使い続けます。Docker Hub で同じ名前のイメージが更新されても、反映されません。更新するときは、管理画面の言語の設定で、新しいタグかダイジェスト (`esolang/python3@sha256:...`) を指定します。
