# esolang battle 2

いろいろなプログラミング言語 (esolang) で問題を解き、陣取りなどの盤面で競うコンテストのプラットフォームです。[TSG](https://tsg.ne.jp) が開発し、運営しています。

- 提出を自動で判定し、結果を盤面と順位表に反映します
- 言語ごとの実行環境は、[esolang-box](https://github.com/hakatashi/esolang-box) の Docker イメージを使います
- プログラムは、サーバーの Docker か [Modal](https://modal.com) で実行します

## 構成

| 場所              | 内容                                                         |
| ----------------- | ------------------------------------------------------------ |
| `apps/web`        | 画面と API。Next.js、tRPC、NextAuth。管理画面は Refine       |
| `apps/worker`     | 判定、コードテスト、盤面の更新。BullMQ のジョブを処理する    |
| `packages/common` | 盤面のルール、入力の検証、共通の設定                         |
| `packages/db`     | Prisma のスキーマとマイグレーション、DB の操作               |
| `scripts`         | デプロイ、バックアップ、監視、言語のイメージの管理、負荷試験 |
| `docs`            | 要件、運用の手順、調査の記録                                 |

提出は、次の順に処理されます。

1. Web が提出を DB に保存し、Redis のキューに入れる
2. worker がテストケースごとに新しい環境でプログラムを実行し、判定する
3. 判定が終わった提出を、提出の順番で盤面に反映する

## 開発する

Node.js 22 以上、Docker、pnpm (`corepack enable` で使えます) が必要です。

```sh
pnpm install

# DB と Redis を、このコンピューターの中だけに公開して起動する
cp docker-compose.override.example.yml docker-compose.override.yml
docker compose up --detach --wait db redis

# 開発用の設定。pnpm のコマンドを実行する端末ごとに読み込む
cat > .env.development.local <<'EOF'
export DATABASE_URL=postgresql://postgres:password@127.0.0.1:5432/esolang_battle_2
export REDIS_URL=redis://127.0.0.1:6379
export NEXTAUTH_URL=http://localhost:3001
export NEXTAUTH_SECRET=development-only
export ADMIN_EMAIL=admin@example.com
export ADMIN_PASSWORD=development-only
EOF
. ./.env.development.local

pnpm run build:common
pnpm run build:db
pnpm run migrate
pnpm --filter @esolang-battle/db run seed   # 管理者を作る

pnpm run dev:web      # http://localhost:3001
pnpm run dev:worker   # 別の端末で実行する
```

`admin@example.com` と `development-only` でログインし、管理画面で言語 (例: `esolang/python3`)、コンテスト、問題、盤面の順に作ると、提出を試せます。初めて使う言語のイメージは、先に `docker pull` で取得します。

Slack でのログインを試すときだけ、`SLACK_CLIENT_ID` と `SLACK_CLIENT_SECRET` も設定します。

### 確認

```sh
pnpm run check:types
pnpm run lint
pnpm run format
pnpm test                # 単体テスト
pnpm test:integration    # 結合テスト。専用の DB と Redis を起動する
```

CI でも同じものを実行します。

### 変更を送る

- 単独で終わる変更は、`main` に PR を出します
- 続けて何度も変更する作業は、`reliability` (安定性と保守) や `authorization` (権限) のような作業ごとのブランチに小さな PR をまとめ、区切りで `main` に PR を出します
- `main` へのマージは運営が行います
- `main` に入ると、CI が本番用のイメージを公開します
- DB を変更するときは、[前の版のコードでも動く変更](docs/operations/deploy.md#db-を変更する-pr-を作るとき)にします
- 要件に関わる変更は、[非機能要件](docs/non-functional-requirements.md)を先に確かめます

コーディングエージェント向けの説明は [AGENTS.md](AGENTS.md) にあります。

## 運用する

| やりたいこと                     | 手順                                                         |
| -------------------------------- | ------------------------------------------------------------ |
| デプロイ、前の版に戻す           | [deploy.md](docs/operations/deploy.md)                       |
| コンテストを開催する             | [contest.md](docs/operations/contest.md)                     |
| 障害に対応する                   | [incident.md](docs/operations/incident.md)                   |
| 通知を設定する                   | [monitoring.md](docs/operations/monitoring.md)               |
| バックアップ、復元               | [backup.md](docs/operations/backup.md)                       |
| 実行先の切り替え、言語の版の変更 | [execution-backend.md](docs/operations/execution-backend.md) |
| 負荷試験                         | [load-test.md](docs/operations/load-test.md)                 |

サーバーの設定は [.env.example](.env.example) を `.env` にコピーして書きます。

## 外部から使う

コンテストの一覧、盤面、提出の一覧を取得する API があります。仕様は、動いているサーバーの `/api/openapi.json` で見られます。
