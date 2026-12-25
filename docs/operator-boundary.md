# 運営側に見えるもの、見えないもの（AWAI-2964）

アプリの内容を Awai FS に保存し、Yataverse に写しを置くときの保証です。2026-12-25 の `main` について書いています。
**「個人情報ゼロ」「漏洩しない」とは言いません。** 下の表の「見える」は、運営側に残ります。

## データの分類

| データ | 運営側（Yataverse） | 保存先（Backblaze B2） | 受け取る相手 | 保持と削除 |
|---|---|---|---|---|
| アプリの内容、file 名、アプリ名、file の数 | 見えない。封をした pack だけが届く | 見えない | 共有した範囲だけ読める | 端末: 本人が消すまで。server: 消す機能はまだない |
| 復旧キー、アカウントキー | 届かない | 届かない | 届かない | 端末の Keystore と、本人の控え |
| OAuth の token | 通信の間だけ memory にある。log と保存先には書かない | 見えない | — | 保存しない |
| pack の数、大きさ、時刻、アカウントの公開鍵、確定の番号 | **見える** | **見える**（名前、大きさ、時刻） | — | server に残る。消す機能はまだない |
| IP アドレス | **見える**（通信の相手として） | Worker の IP だけ | — | Worker の log には書かない。Cloudflare 側の記録は設定で止めている |
| 書き込みの受領証（公開鍵の digest、時刻、大きさ） | **見える** | **見える** | — | [180 日の設計](https://github.com/network-awai/app-itonami-yataverse/blob/main/docs/receipt-retention-erasure.md)。自動の削除はまだ入れていない |
| 請求、問い合わせ、不正対策の情報 | 保存の経路では扱わない | 見えない | — | 別の仕組みで扱い、ここには混ぜない |

`/ipfs/` は公開の block の場所です。client が封をせずに送れば、平文が残ります。Worker は封の有無を判定できません。封をするのは client の仕事です。

## 鍵

- 鍵は端末で作ります。運営側に預ける場所も、運営側だけで開ける方法もありません。
- 戻すには、アカウントキーと、各アプリの復旧キーの両方が要ります。アカウントに入り直しても、復旧キーの代わりにはなりません（[account-sync.md](account-sync.md)）。
- **両方の控えをなくし、端末もなくすと、誰にも戻せません。**
- 端末は何台でも使えます。同じ 2 つの鍵を入れます。端末ごとの失効はまだありません。
- 場所の鍵を替えるには、古い鍵と新しい鍵の両方の署名が要ります（[host/README.md](../host/README.md)）。アプリの内容を新しい復旧キーで封をし直す処理は、まだありません。
- 組織で使うときは、組織が持つ鍵から、範囲と期限を狭めた許可を人ごとに渡します。退職のときは許可を取り消し、新しい鍵の世代に進みます。すでに渡した暗号文は、その人が持つ古い鍵で読めます（[試験](https://github.com/network-awai/network-awai-apex/blob/main/otehon/owner-store/SHARING-QUALIFICATION.md)）。運営側に頼んで開けることはできません。

## 検査と、その範囲

| 目標 | 測った範囲 | 結果 | 検出器の確かめ方 |
|---|---|---|---|
| 運営側に平文、鍵、token が 0 件 | 封をした記録を 6 つの経路で保存。目印を 37 の route に、path、query、header、body で送る。保存先が失敗する場合も含む。Worker の log と保存先を探す（[試験](https://github.com/network-awai/app-itonami-yataverse/blob/main/test/operator-canary.test.mts)） | 0 件。最初の実行では、失敗の log に平文と token が出たので直した | 目印を hex、percent、UTF-16、base64 の 3 つのずれで見つける。封をしない block は 1 件見つかる |
| 実際の server に届く通信で 0 件 | 仮想端末と yataverse.com、47 回、25.9 kB（[記録](https://github.com/network-awai/awai-os/blob/main/docs/evidence/awai-4117-sync/README.md)） | 0 件 | 同じ記録のとおり |
| 同意しないとき、外への通信が 0 件 | 上の仮想端末の試験と、`rust/sync/tests/sync.rs`、`rust/sync/tests/grant.rs` | 0 件 | 同意した後は通信がある |
| 許可のない復号が 0 件 | 違う鍵、別のアプリの鍵、期限切れ、広げようとした許可、取り消した許可（[試験](https://github.com/network-awai/network-awai-apex/blob/main/otehon/owner-store/SHARING-QUALIFICATION.md)、`rust/app-store/tests/`） | 0 件 | 検査を外した 2 つの版で、試験が失敗する |
| 古い内容、書き換えた内容を断る | `rust/sync/tests/sync.rs`、`host/commit-chain.test.mts` | すべて断る | 正しい内容は通る |

調べていないもの: Cloudflare 側の記録（metrics と trace）。crash の記録は、Worker では例外の log だけで、上の検査に入っています。support 用の書き出しは存在しません。作るときは、同じ目印の検査を通します。写しの backup は同じ暗号文です。

## 配布が侵されたとき

悪い更新は、復号した内容を盗めます。暗号化では防げません。対象ごとに、次を求めます。

| 対象 | 更新の確認 | 版の固定 | 戻し方 | まだないもの |
|---|---|---|---|---|
| Android のアプリ | APK の署名と、署名付きの Store catalog の digest | catalog の revision と SHA-256 | 前の revision を新しい番号で出す | 別の人による再現 build |
| Web の画面 | 配信元を信じるしかない | store.itonami.app は release ごとの CID | 前の CID に戻す | 配信元とは別の場所での照合。そのため、Web だけで鍵を扱う画面は「運営側から守られる」と書かない |
| Yataverse の Worker | 内容の hash と、確定の署名を client が確かめる | commit と Worker の版 | 前の版に戻す | — |

**配信元が、自分で配る file の hash も配っているとき、その hash は独立した確認に数えません。** 署名の公開鍵か、別の場所にある記録と比べた場合だけを数えます。

## 別々に測るもの

暗号文の写しがあることと、戻せることは別です。1 つの数字にまとめません。

| 項目 | いまの値 | 条件 |
|---|---|---|
| 片方の保存先を失って、全部読めるまで（RTO） | 6.3 秒と 23.0 秒。失ったデータ 0 | 24 個、24 MB。2 台とも同じ運用者の機械（[記録](https://github.com/network-awai/network-awai-apex/pull/619)） |
| 端末をなくしたときに失う範囲（RPO） | 最後に送った後の変更 | 送る前の内容は端末にしかない。画面は「まだ送っていません」と示す |
| 取り消しが効くまで | 接続中 2.1〜6.8 秒、切断中 24.3〜28.1 秒（上限 30 秒） | 2 台の機械、合成データ（[記録](https://github.com/network-awai/network-awai-apex/pull/636)） |
| 漏れる metadata | 上の表の「見える」のとおり | 大きさと時刻から使い方を推測されうる。隠す処理はない |
| 運用者の違う保存先からの復旧 | **測っていない** | AWAI-2816 |
