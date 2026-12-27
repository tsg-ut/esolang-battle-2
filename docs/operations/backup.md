# バックアップと復元

バックアップは、サーバーの `backups/` に置きます。通常は 1 日 1 回、開催中は 1 時間に 1 回取り、14 日たつと消します。

**別の場所への転送先は、まだ決まっていません。** サーバーのディスクが壊れると、DB とバックアップの両方を失います。決まるまでは、大きな開催の後に手元へコピーしてください。

ファイルにはメールアドレスとパスワードのハッシュを含みます。共有のフォルダーやチャットには置かないでください。

## 設定する

`crontab -e` で追加します。Docker の操作に `sudo` が必要なサーバーでは、`sudo crontab -e` を使います。`/path/to` は、リポジトリの場所に変えます。

```
*/10 * * * * cd /path/to/esolang-battle-2 && scripts/backup.sh --if-due >> backups/cron.log 2>&1
```

10 分ごとに呼びますが、前回から 1 日 (開催中は 1 時間) たっていなければ何もしません。最初に 1 回、手で `scripts/backup.sh` を実行して、`backups/` を作ります。

置き場所と日数は、`.env` の `BACKUP_DIR` と `BACKUP_KEEP_DAYS` で変えられます。

## 復元できるかを試す

半年に 1 回と、大きな開催の前に実行します。一時的な別の DB に復元するため、動いているサービスには影響しません。

```sh
scripts/restore.sh --check
```

最新のバックアップと今の DB の、利用者、コンテスト、提出の件数を表示します。

## 復元する

```sh
scripts/restore.sh --replace backups/esolang-20270101T000000Z.dump
```

1. 別の名前の DB に復元し、件数を表示して、続けるかを確認します。ここまでは何も変わりません
2. Web と worker を止めて DB を入れ替え、マイグレーションを実行して再開します

バックアップより後の提出、登録、設定の変更は失われます。今の DB は、`esolang_battle_2_before_日時` の名前で残ります。不要だと確かめてから、手で消してください。

```sh
docker compose exec db sh -c 'psql -U "$POSTGRES_USER" -d postgres'
# DROP DATABASE "esolang_battle_2_before_20270101_000000";
```
