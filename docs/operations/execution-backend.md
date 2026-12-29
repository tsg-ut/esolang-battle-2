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

4. 「限定公開」のコンテストに提出して、`AC` になることを確かめます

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

## 言語のイメージの版を固定する

言語のイメージは、`esolang/python3@sha256:...` のようにダイジェストまで指定します。Docker Hub で同じ名前のイメージが更新されても、判定の環境が変わらないようにするためです。言語を追加したときと、版を上げるときに実行します。

```sh
scripts/pin-images.sh                        # まだ固定していない言語を、今の版に固定する
scripts/pin-images.sh --update python3       # 指定した言語を、今の版に上げる。言語を省略すると全言語
scripts/pin-images.sh --to 2.5.0 python3     # 指定したタグかダイジェストの版にする
scripts/pin-images.sh --revert python3       # 1 つ前の版に戻す

scripts/pin-images.sh --list                 # 言語の ID、名前、今の版
scripts/pin-images.sh --history python3      # これまでの変更
scripts/pin-images.sh --tags python3         # 選べるタグ
```

- 言語は、ID、名前、イメージ名 (`python3` など) で指定します。空白を含む名前は引用符で囲みます。複数を並べられます。イメージ名で指定すると、そのイメージを使うすべての言語が対象になります
- 上の 4 つは、変更する内容を表示するだけです。確かめてから `--apply` を付けて実行します。DB のバックアップを取り、イメージを今の実行先に取り込んでから、言語の設定を書き換えます
- 変更できなかった言語は `失敗` と表示し、終了コードが 1 になります。ほかの言語は変更されています。もう一度実行すると、残りだけを処理します
- 言語の指定に誤りがあれば、何も変更しません
- 開催の 24 時間前から終了までは変更できません。急ぐときは `--force` を付けます
- 変更は、管理画面の「Operation Logs」に残ります。`--revert` は、管理画面での変更も含めて、記録にある 1 つ前の版に戻します。もう一度実行すると、戻す前の版になります
- Docker Hub から古い版が消されていて、実行先にも残っていなければ、その版には戻せません。このときは `失敗` になり、今の版のまま変わりません
- 実行先を切り替えると、切り替えた先でのイメージの取り込みが改めて必要になります

### 1 つの言語の版を上げる手順

```sh
scripts/pin-images.sh --update python3           # 1. 変更する内容を確かめる
scripts/pin-images.sh --update python3 --apply   # 2. 変更する
scripts/check-judge.sh python3                   # 3. 過去の提出の判定が変わらないことを確かめる
scripts/pin-images.sh --revert python3 --apply   # 4. 「違い」の原因が新しい版のときだけ、戻す
```

## 判定の結果が変わらないことを確かめる

判定済みの提出をもう一度実行し、記録されている結果と比べます。実行先を切り替えた後、言語のイメージの版を上げた後、判定の処理を変えた後に実行します。DB は変更しません。

```sh
scripts/check-judge.sh                # 言語と結果の組み合わせごとに、最も新しい提出を 1 件ずつ
scripts/check-judge.sh python3        # 指定した言語だけ。問題ごとにも 1 件ずつ選ぶ
scripts/check-judge.sh --contest 10   # 1 つのコンテストの提出だけ
scripts/check-judge.sh --limit 20     # 多くても 20 件
```

- 開催の 1 時間前から終了までは動きません。判定と同じサーバーの性能を使うためです
- `modal` のときは、提出を実行した分の費用がかかります
- `違い` は、原因を調べます。乱数や時刻を使うプログラム、判定の後にテストケースやチェッカーを変えた問題では、正しく動いていても違いが出ます
- `時間切れによる違い` は、制限時間の境界にある提出で起きます。`TLE` を追加する前の提出では、時間切れが `RE` などで記録されているため、これにも違いが出ます
