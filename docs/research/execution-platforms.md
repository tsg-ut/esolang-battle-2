# 実行プラットフォームの調査と比較

提出とコードテストのプログラムをどこで実行するかを、2026 年 12 月に調べた結果です。要件は[非機能要件](../non-functional-requirements.md)を参照してください。

料金と仕様は調査時点のものです。**手元で試したと書いていないものは、公式資料を読んだだけで、動作は確かめていません。** 採用する前に、各社のページで最新の内容を確認してください。

## 結論

**Modal Sandboxes を使います。** 下の合格の条件を、実際に動かして確かめました ([検証の結果](#modal-の検証の結果))。設定で Docker にも切り替えられます。

最初は、提出を常にサーバー上の VM で判定し、混雑時のコードテストだけを外部に逃がす予定でした。本番のサーバーは空きメモリが少なく、VM を置く余裕がないため、すべてを Modal で実行する方針に変えました。

## 選ぶ基準

- 約 70 言語の既存イメージ (x86_64) を、少ない変更で使える。イメージは root での実行を前提にしている
- 32 ビットのプログラム (x86asm) と、chroot を使うイメージ (bash-busybox) が動く
- 実行ごとに環境を捨てられ、外部への通信を遮断できる
- コードテストの結果が、95% で 15 秒以内に出る
- 小規模な利用で、固定費がほとんどかからない

## サーバー上で実行する方式

| 方式                      | 隔離                               | 言語の互換性                    | 性能                                | 評価                     |
| ------------------------- | ---------------------------------- | ------------------------------- | ----------------------------------- | ------------------------ |
| Docker のみ (現状)        | カーネルを共有する                 | 基準                            | 基準                                | 外部に公開するには不十分 |
| Docker + gVisor           | カーネルへの直接の呼び出しを減らす | 32 ビットのプログラムが動かない | 重いコンパイルで最大約 1.4 倍の時間 | 一部の言語が使えなくなる |
| ローカル VM の中の Docker | 専用のカーネルを持つ               | 現状と同じ見込み                | サーバーの性能が上限                | メモリが足りず見送り     |
| VM + gVisor               | 最も強い                           | gVisor と同じ制約               | gVisor と同程度                     | 当面は不要               |
| 開催中だけ借りるサーバー  | サーバーごと分かれる               | 現状と同じ見込み                | 大きさを選べる                      | 大規模な開催で使う       |

gVisor は手元で試しました。C、C++、Python、Whitespace は動き、x86asm は `Exec format error` になりました。[gVisor の FAQ](https://gvisor.dev/docs/user_guide/faq/) も、AMD64 か AArch64 向けにビルドしたプログラムを対象としています。

## 外部の実行サービス

「記載なし」は、読んだ公式ページで見つからなかったという意味です。

| サービス              | 隔離               | 既存イメージの利用                                                         | 通信の遮断                   | 主な問題                                                      |
| --------------------- | ------------------ | -------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------- |
| **Modal Sandboxes**   | gVisor か microVM  | レジストリのイメージを指定できる。常に root で動く                         | `block_network=True`         | 起動時間と東京の対応は記載なし                                |
| **AWS Lambda 関数**   | microVM            | Lambda 用の起動処理と、権限の修正が必要                                    | VPC の設定が必要             | 環境が使い回される。言語ごとに関数が必要                      |
| AWS Lambda MicroVM    | microVM            | Dockerfile から作る                                                        | 設定が必要                   | 起動ごとの読み込み料が高くなる見込み                          |
| E2B                   | VM                 | イメージからテンプレートを作る。対応するディストリビューションに制限がある | `allowInternetAccess: false` | 無料プランは同時 10 件、作成は毎秒 1 件まで。上位は月 150 USD |
| Google Cloud Run      | gVisor か microVM  | 64 ビットの実行ファイルのみ                                                | VPC の設定が必要             | 32 ビットに非対応。環境が使い回される                         |
| Cloud Run sandboxes   | 資料から判断できず | ルートファイルシステムのテンプレート                                       | 既定で遮断                   | プレビュー版                                                  |
| Fly Machines          | VM                 | 任意のイメージ                                                             | 設定が見つからない           | 新規作成に十数秒かかることがある                              |
| Cloudflare Containers | microVM            | Dockerfile で指定する                                                      | `enableInternet: false`      | イメージの保存がアカウント合計 50GB まで                      |
| Azure 動的セッション  | Hyper-V            | 任意のイメージ                                                             | 既定で遮断                   | 専用の大型サーバー単位の課金                                  |

### 料金

公開されている単価から、1 vCPU (Modal は 1 コア)、メモリ 2GB で 5 秒の実行を月 4,000 回行う場合を計算しました。イメージの保管料、通信料、起動にかかる時間は含みません。

| サービス              | 計算料金   | 固定費と無料枠                                                  |
| --------------------- | ---------- | --------------------------------------------------------------- |
| Modal Sandboxes       | 約 1.1 USD | 無料プランに月 30 USD 分の利用枠 (要確認)                       |
| E2B                   | 約 0.5 USD | 無料プランに 1 回限りの 100 USD 分                              |
| AWS Lambda 関数       | 約 0.7 USD | 毎月の無料枠がある。イメージの保管料が別に月 3 USD 程度の見込み |
| Google Cloud Run      | 約 0.6 USD | 無料枠に収まる見込み                                            |
| Cloudflare Containers | 未計算     | 有料プランの月 5 USD が必要                                     |
| Fly Machines、Azure   | 未計算     | 必要な単価をページから読み取れなかった                          |

この規模では計算料金の差は小さく、**互換性、起動時間、管理の手間で選ぶべきです。**

### Modal Sandboxes を第一候補とする理由

- 実行時にイメージを選べるため、言語ごとに関数やテンプレートを管理しなくてよい
- 常に root で動くため、イメージの権限を直さなくてよい見込み
- 実行ごとにサンドボックスを作るため、前の実行の影響が残らない

### AWS Lambda 関数を使う場合に必要な対応

- 環境と `/tmp` が使い回されるため、テナント分離モードで実行ごとに別の ID を渡す
- 読み取り専用のファイルシステムと、非 root のユーザーで動くようにする。同じ制限を手元で再現すると、試した 5 言語はそのままではすべて失敗し、`/root` と `/bin/script` に読み取りの権限を付けると 5 言語とも動いた。Lambda 上では試していない
- 送受信の上限 (6MB) を超える出力を扱う
- chroot を使うイメージは動かない見込み

### 見送ったものの理由

- **Google Cloud Run**: 公式の条件が「64 ビットの実行ファイル」で、信頼できないコード向けの機能はプレビュー版だった
- **Fly Machines**: 通信を遮断する設定が見つからなかった
- **Cloudflare Containers**: 全言語のイメージが保存の上限に収まらない可能性がある
- **Azure 動的セッション**: 専用サーバー単位の課金で、小規模な利用に合わない
- **E2B**: 無料プランの同時実行数が少なく、上位プランは固定費が高い。安さは利点なので、Modal と Lambda が合わなければ再検討する

## 合格の条件

次を含む言語を動かして確かめます。Modal が合格したため、Lambda では試していません。

- 軽い言語、C++ などコンパイルが重い言語、イメージが大きい言語
- 32 ビットの x86asm、chroot を使う bash-busybox、実行に時間がかかる 05AB1E

| 項目     | 合格の条件                                                               |
| -------- | ------------------------------------------------------------------------ |
| 互換性   | ローカルと同じ出力になる。動かない言語は出題しないため、少数なら許容する |
| 時間     | 初回の起動を含めて、95% が 15 秒以内                                     |
| 同時実行 | 25 件を同時に実行できる                                                  |
| 隔離     | 外部と通信できず、前の実行のファイルやプロセスが残らない                 |
| 費用     | 月 10 USD 以内で、上限を設定できる                                       |

## Modal の検証の結果

2026 年 12 月 28 日に、上の条件を確かめました。**gVisor ではなく `vm` 方式を使います。** x86asm は gVisor では動かず、`vm` では動きました。

| 項目     | 結果                                                                                                                                   |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 互換性   | 70 言語の 132 件中 131 件が正しい出力だった。残る `riscv` の `cat` は、Docker でも同じく失敗する。Docker だけで動く言語はなかった      |
| 時間     | 起動などで約 1.5 秒が加わる。イメージの取り込み後に全言語を 20 件並列で動かし、中央値 2.0 秒、95% が 9.9 秒以内。最長は Swift の 25 秒 |
| 同時実行 | 50 件を同時に実行できた。作成は毎秒 25 件までで、超えるとライブラリが待ってやり直す                                                    |
| 隔離     | 外部のアドレスへの接続も名前解決も失敗した。無限ループ、fork の繰り返し、メモリの使いすぎは、ほかの実行に影響せずに止まった            |
| 費用     | 請求額は公開の単価 (1 コア 1 時間 0.1419 USD、メモリ 1GB 1 時間 0.024 USD) とほぼ合った                                                |

- C++ で `regex` を使う 22 ケースの提出は、全ケースを並列にすると約 8 秒だった。手元の PC で 4 件並列にした Docker では約 71 秒だった
- Swift を初めて動かしたときは、イメージの読み込みを待って実行に 25 秒かかった。読み込みが済んだマシンでは約 2 秒だった。取り込み後でも、別のマシンで動くと再び遅くなることがある。16 件を同時に動かすと、1 件が制限時間の 20 秒を超えた。やり直しは 2 回までで、3 回続けて遅ければ、誤って `TLE` になる可能性が残る
- Modal の側の制限時間だけに頼ると、終了を知るまでに 30 秒ほど遅れることがあった。コンテナの中でも制限する

### 負荷試験

3 時間、50 人の開催で最も混む時間帯と同じ頻度 (1 分あたり提出 10.7 件、コードテスト 32 件) を、手元の PC から 5 分間続けました。worker は 2 台で、並列数は 1 台あたり提出 5 件、コードテスト 5 件です。提出 53 件はすべて正しく判定されました。

| 項目                   | 結果 (95%) | 目標  |
| ---------------------- | ---------- | ----- |
| 提出の待ち時間         | 0.0 秒     | 10 秒 |
| 提出から結果まで       | 10.1 秒    | 45 秒 |
| コードテストの結果まで | 6.8 秒     | 15 秒 |

費用は約 0.1 USD でした。

### 費用の見積もり

3 時間、50 人、提出 960 件とコードテスト 2,880 回の場合です。判定時間は[実績](../non-functional-requirements.md#想定する負荷)、起動時間は 1 回 2 秒としました。

| 問題                                             | 1 回の開催の費用 |
| ------------------------------------------------ | ---------------- |
| 実績と同じ程度の問題                             | 約 1.7 USD       |
| 全員が `regex` などの重い C++ を 22 ケースで提出 | 約 7 USD         |

## 参考資料

- Modal: [料金](https://modal.com/pricing)、[Sandboxes](https://modal.com/docs/guide/sandbox)、[通信](https://modal.com/docs/guide/sandbox-networking)、[既存イメージ](https://modal.com/docs/guide/existing-images)
- AWS Lambda: [料金](https://aws.amazon.com/lambda/pricing/)、[上限](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html)、[実行環境の再利用](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtime-environment.html)、[テナント分離](https://docs.aws.amazon.com/lambda/latest/dg/tenant-isolation.html)、[コンテナイメージ](https://docs.aws.amazon.com/lambda/latest/dg/images-create.html)、[MicroVM のイメージ](https://docs.aws.amazon.com/lambda/latest/dg/microvms-images.html)、[MicroVM の通信](https://docs.aws.amazon.com/lambda/latest/dg/microvms-networking.html)
- E2B: [料金](https://e2b.dev/pricing)、[上限](https://docs.e2b.dev/billing.md)、[ベースイメージ](https://docs.e2b.dev/template/base-image.md)、[通信](https://docs.e2b.dev/network/internet-access.md)
- Google Cloud Run: [料金](https://cloud.google.com/run/pricing)、[実行環境](https://docs.cloud.google.com/run/docs/about-execution-environments)、[コンテナの条件](https://docs.cloud.google.com/run/docs/container-contract)、[sandboxes](https://docs.cloud.google.com/run/docs/code-execution)
- Fly Machines: [概要](https://docs.fly.io/machines/overview)、[料金](https://docs.fly.io/about/pricing)
- Cloudflare: [上限](https://developers.cloudflare.com/containers/platform-details/limits/)、[料金](https://developers.cloudflare.com/containers/pricing/)、[通信](https://developers.cloudflare.com/sandbox/network/)
- Azure: [カスタムコンテナのセッション](https://learn.microsoft.com/en-us/azure/container-apps/sessions-custom-container)、[課金](https://learn.microsoft.com/en-us/azure/container-apps/billing)
- gVisor: [FAQ](https://gvisor.dev/docs/user_guide/faq/)、[性能](https://gvisor.dev/docs/architecture_guide/performance/)
