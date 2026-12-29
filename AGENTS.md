# AGENTS.md

コーディングエージェント向けの説明です。構成と開発の始め方は [README.md](README.md) にあります。

## 最初に読むもの

- [docs/non-functional-requirements.md](docs/non-functional-requirements.md): 守る要件と優先順位。結果の正しさと公平さ、漏れないこと、提出を失わないことの順に優先する
- [docs/roadmap.md](docs/roadmap.md): 決まっていることと、運営に確認することの範囲
- 権限、公開状態、チームに関わる変更は、[docs/authorization-specification.md](docs/authorization-specification.md)
- 運用に関わる変更は、`docs/operations/` の該当する手順

## 確認

変更した後に実行する。CI でも同じものを実行する。

```sh
pnpm run check:types
pnpm run lint
pnpm run check-format      # 直すときは pnpm run format
pnpm test
pnpm test:integration      # 数分かかる。Docker が必要
pnpm test:integration apps/worker/test -t '再判定'   # 一部だけ実行する
```

- 判定、提出、権限、盤面を変えたら、結合テスト (`apps/*/test`) を追加する。テスト用のデータは `packages/db/test/fixtures.ts` で作る
- worker の結合テストは、ビルドした `dist/` を動かす。`test-integration.sh` がビルドも行う
- `EXECUTION_BACKEND=modal` での実行は費用がかかる。頼まれたときだけ行う

## コードの決まり

- 画面用の API は `apps/web/src/server/routers`。入力は zod で検証し、共通のスキーマは `packages/common` に置く
- 権限の確認は、画面ではなくサーバーで行う。判定は `apps/web/src/server/authorization` だけで決め、ほかの場所では `requireContest` と `visibleSubmissions` を使う。tRPC を通さずに DB を読むページも同じ
- API の応答に、パスワード、トークン、他人のメールアドレスを含めない。開催中は、他チームの提出と、サンプル以外のテストケースの中身も返さない
- 管理用の API は、コンテストごとの操作に `contestProcedure`、一覧に `managedListProcedure`、全体に関わる操作に `rootProcedure` を使う。変更は `AdminLog` に記録される
- worker の `lib` は役割ごとに分かれている (`execution`、`images`、`judge`、`monitoring`)。実行先に関わる変更は、`docker.ts` と `modal.ts` の両方で動くようにする
- 運営や基盤の失敗は、参加者の失敗 (`RE` など) にせず `IE` にする
- コメントは日本語で、コードから読み取れない理由だけを書く

## DB

- スキーマを変えたら、`pnpm run migrate --name <名前>` でマイグレーションを作り、一緒にコミットする
- 前の版のコードでも動く変更だけにする。列や値の削除と改名は、後の版に分ける。CI の `previous-version` が確かめる
- 適用済みのマイグレーションは書き換えない

## 依存パッケージ

- `pnpm-workspace.yaml` の `minimumReleaseAge` と `trustPolicy` は、乗っ取られた版を防ぐための設定。エラーになっても、除外して通さない

## してはいけないこと

頼まれていない限り、次のことをしない。

- 本番のサーバーと DB の操作、`main` への push とマージ
- 既存のデータの削除や、元に戻せない変更
- `scripts/` のコマンドの `--force`。開催中の変更を止める仕組みを外すため

このリポジトリは公開されている。トークン、Webhook の URL、本番のサーバーの情報、直していない脆弱性の詳細を、コード、文書、PR に書かない。

## PR

- 小さく分けて出す。単独で終わる変更は `main` に向ける
- 続けて何度も変更する作業は、作業ごとのブランチ (`reliability`、`authorization` など) に向けて出し、区切りで `main` への PR を 1 つ出す。別の作業の変更を混ぜない
- 本文は日本語で、利用者から見える変化、確認したこと、確認できていないことを書く
