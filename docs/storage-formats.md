# 保存形式とファイルシステムの比較

<!-- osdk/storage-formats.json から作る。直接は書き換えない: cd osdk && node storage-formats.mts -->

2026-12-11 調べ。項目は OSDK の `StorageFormat` と `FormatFeature` の定義に従う。

○ ある　△ 一部だけ　× ない　？ 確認できていない　† 公式資料では確かめていない（一般的な知識による）

## 保存形式（ほかのファイルシステムの上に置くもの）

| | AwaiFS (awai-graph-v1) | WNFS | Kopia | restic | BorgBackup 1.4 | Cryptomator | Kubo (UnixFS) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 状態 | 実装済み。製品では未使用 | 仕様は作成途中。測定は rs-wnfs 0.3.0 | 公開中。測定は 0.23.1 | 公開中。測定は 0.20.0 | 公開中。測定していない | 公開中。測定は cryptofs 2.9.0 | 公開中。測定は Kubo 0.41.0 |
| 暗号化 | ○ AES-256-GCM | ○ XChaCha20-Poly1305 | ○ AES-256-GCM か ChaCha20-Poly1305 | ○ AES-256-CTR と Poly1305 | ○ AES-256-CTR と MAC | ○ AES-GCM | ×† |
| 名前を隠す | ○ | ○ | ○ | ○ | ○ | ○ AES-SIV | × 名前はそのまま残る |
| 改変の検出 | ○ SHA-256 と GCM | ○ CID と Poly1305 | ○ ハッシュと認証付き暗号 | ○ SHA-256 と Poly1305 | ○ HMAC-SHA-256 か BLAKE2b | ○ GCM | ○ CID |
| 履歴 | ○ | ○ | ○ | ○ | ○ | ×† | △ 古い版は別の CID で残る† |
| タグ検索 | ○ ファイル単位 | ×† | △ 版に付ける† | △ 版に付ける† | ×† | ×† | ×† |
| 圧縮 | ○ Zstandard | ？ | ○ Zstandard、S2 など | ○ Zstandard | ○ LZ4（既定）、Zstandard など | ×† | ×† |
| 重複の排除 | ○ 同じ所有者の中 | ？ | ○ 保存先全体 | ○ 保存先全体† | ○ 保存先全体 | × ファイルごとに別の鍵 | ○ 同じ塊は同じ CID |
| 他人との共有 | × | ○ 鍵を渡した範囲だけ | △ 合言葉を共有。権限は分けられない | △ 合言葉を共有† | △ 複数の利用者では秘密性が弱まる | △ 合言葉を共有† | ○ CID を知る人に公開† |
| 区切り | 最大 256 KiB、固定 | 最大 256 KiB | 約 4 MiB、可変 | 0.5〜8 MiB、可変 | 0.5〜8 MiB、可変 | 32 KiB、固定 | 256 KiB か 1 MiB |
| ライセンス | Apache-2.0 | ？ | Apache-2.0 | BSD-2-Clause | BSD（3条項） | AGPL-3.0 | MIT / Apache-2.0 |
| 保存 256 MiB | 0.29 秒 | 7.95 秒 | 1.10 秒 | 1.54 秒 | ？ | 0.80 秒 | 0.33 秒 |
| 復元 256 MiB | 0.14 秒 | 3.91 秒 | 1.19 秒 | 0.96 秒 | ？ | 1.65 秒 | 0.78 秒 |

速さは 256 MiB のファイル 1 つを、同じ Mac で 5 回測った中央値。圧縮できないデータを使い、Cryptomator と rs-wnfs にはディスクへの書き込み完了を待たせていない。Kubo は暗号化しない。「？」は測っていない。[詳しい結果](../bench/RESULTS-20261211.md)

## ファイルシステム（ディスクをフォーマットするもの）

| | APFS | OpenZFS | Btrfs | bcachefs | ext4 | NTFS | ReFS | exFAT |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 状態 | 公開中 | 公開中 | 公開中 | 公開中。Linux 6.18 から本体とは別に配布 | 公開中 | 公開中 | 公開中 | 公開中 |
| 暗号化 | ○ AES-XTS（FileVault） | ○ AES-256-GCM（選択制） | ×† | ○ ChaCha20-Poly1305（選択制） | △ フォルダ単位（fscrypt） | ○ BitLocker、EFS | ○ BitLocker | ×† |
| 名前を隠す | ○ ボリューム全体 | ○ | ×† | ○ | △ 暗号化したフォルダだけ | △ BitLocker のときだけ† | △ BitLocker のときだけ† | ×† |
| 中身の破損検出 | ×† | ○ Fletcher-4（既定） | ○ CRC32C（既定） | ○ CRC32C など | ×† | ×† | △ 選択制 | ×† |
| 管理情報の破損検出 | ○ Fletcher-64† | ○† | ○ CRC32C（既定） | ○ | ○ CRC32C | ？ | ○ | △ 起動領域とファイル名簿だけ |
| スナップショット | ○ | ○ | ○ | ○ | ×† | ○ VSS | ○ | ×† |
| 圧縮 | △ 一部のファイル† | ○ LZ4、Zstandard など | ○ Zstandard、LZO、zlib | ○ | ×† | ○ Lempel-Ziv | ○ | ×† |
| 重複の排除 | △ 複製時だけ共有 | ○ 既定はオフ | △ 保存後にまとめて | ×† | ×† | △ サーバー版の機能† | ○ | ×† |
| 途中終了への備え | ○ コピーオンライト | ○ コピーオンライト† | ○ コピーオンライト | ○ コピーオンライト | ○ ジャーナル | ○ 取引ログ | ○ 別の場所に書く方式† | △ 書き込み途中の印だけ |
| 区切り | 4 KiB† | 128 KiB（既定）† | 4 KiB（既定） | ？ | 通常 4 KiB | 4 KiB（既定） | 4 KiB か 64 KiB | 最大 32 MiB |
| 使える OS | Apple 製品 | Linux、FreeBSD | Linux | Linux | Linux | Windows | Windows Server | Windows、macOS、Linux† |

## 読み方の注意

- 2 つの表は役割が違うので、行をまたいで優劣を決められない。保存形式は、ファイルシステムの上のフォルダに置く。
- AwaiFS は決まった大きさのファイルを専用の形式でフォーマットできる（[awai-disk-1](awai-disk-1.md)）。Finder で開くことや、本物のディスクのフォーマットはまだできない。
- WNFS 向けのパック形式として、既定の CARv1（`src/awai/wnfs/pack.cljc`）と旧単一ハッシュ SHA-256 CARv2（`src/awai/fs/car.cljc`）を後方互換で維持しつつ、標準 IPLD `MultihashIndexSorted (0x0401)` 複数バケット索引（SHA-256 `0x12` + BLAKE3 `0x1e`）による Range 部分読み取りプロファイル（`src/awai/wnfs/pack_v2.cljc`）を追加実装している（合成フィクスチャ検証済み・製品展開未測定。仕様とゴールデンベクタは [cid-hash.md](cid-hash.md)）。
- 破損の検出（CRC など）は、故意の改変を見つける仕組みではない。

## 出典

- AwaiFS (awai-graph-v1): [1](../docs/awai-graph-v1.md) [2](../README.md) [3](../bench/RESULTS-20261211.md)
- WNFS: [1](https://raw.githubusercontent.com/wnfs-wg/spec/main/spec/private-wnfs.md) [2](../bench/RESULTS-20261211.md)
- Kopia: [1](https://kopia.io/docs/advanced/architecture/) [2](https://kopia.io/docs/features/) [3](https://kopia.io/docs/advanced/compression/) [4](https://raw.githubusercontent.com/kopia/kopia/master/LICENSE) [5](../bench/RESULTS-20261211.md)
- restic: [1](https://restic.readthedocs.io/en/stable/100_references.html) [2](https://raw.githubusercontent.com/restic/restic/master/LICENSE) [3](../bench/RESULTS-20261211.md)
- BorgBackup 1.4: [1](https://borgbackup.readthedocs.io/en/stable/internals/security.html) [2](https://borgbackup.readthedocs.io/en/stable/internals/data-structures.html) [3](https://borgbackup.readthedocs.io/en/stable/usage/create.html) [4](https://raw.githubusercontent.com/borgbackup/borg/master/LICENSE)
- Cryptomator: [1](https://docs.cryptomator.org/security/vault/) [2](https://raw.githubusercontent.com/cryptomator/cryptofs/develop/LICENSE.txt) [3](../bench/RESULTS-20261211.md)
- Kubo (UnixFS): [1](https://specs.ipfs.tech/unixfs/) [2](https://raw.githubusercontent.com/ipfs/kubo/master/LICENSE) [3](../bench/RESULTS-20261211.md)
- APFS: [1](https://support.apple.com/guide/security/volume-encryption-with-filevault-sec4c6dc1b6e/web) [2](https://support.apple.com/guide/security/role-of-apple-file-system-seca6147599e/web)
- OpenZFS: [1](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-load-key.8.html) [2](https://openzfs.github.io/openzfs-docs/man/master/7/zfsprops.7.html)
- Btrfs: [1](https://btrfs.readthedocs.io/en/latest/Checksumming.html) [2](https://btrfs.readthedocs.io/en/latest/Introduction.html) [3](https://btrfs.readthedocs.io/en/latest/Compression.html) [4](https://btrfs.readthedocs.io/en/latest/mkfs.btrfs.html)
- bcachefs: [1](https://bcachefs.org/Encryption/) [2](https://bcachefs.org/)
- ext4: [1](https://docs.kernel.org/filesystems/fscrypt.html) [2](https://docs.kernel.org/filesystems/ext4/checksums.html) [3](https://docs.kernel.org/admin-guide/ext4.html) [4](https://docs.kernel.org/filesystems/ext4/blocks.html)
- NTFS: [1](https://learn.microsoft.com/en-us/windows-server/storage/file-server/ntfs-overview) [2](https://learn.microsoft.com/en-us/windows/win32/fileio/file-compression-and-decompression)
- ReFS: [1](https://learn.microsoft.com/en-us/windows-server/storage/refs/refs-overview)
- exFAT: [1](https://learn.microsoft.com/en-us/windows/win32/fileio/exfat-specification)
