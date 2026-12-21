# AwaiFS S4: Layered CoW Multi-Worktree Mount v2 設計仕様書

> **Implementation status (AWAI-4595, M0-M3)**. M0 adds this design document, `osdk/ontology.mts` mount object and action types, and the deterministic `osdk/mount-policy.mts` evaluators. M1 adds `awai-graph-v2` symlink storage, NFSv3 `NF3LNK` (`READLINK` and `SYMLINK`) in the loopback mount, and offline `pnpm` symlink-chain verification. M2 adds split durability tier, stable 64-bit `inodeMap`, and typed whiteouts. M3 adds the 5-layer CoW router (L0/L1/L2 shared read-only, L3 per-worktree delta, L4 scratch), O(1) fork and fail-closed reap via `native/worktree-ctl.mts`, and hierarchical `awaifs-wal` v2 `FilterSlab` search (`native/filter-slab.mts`) measured over 10 concurrent worktrees in `bench/RESULTS-20261221-m3.md`. M4-M5 remain future work described below.

> [!NOTE]
> **既存実装の訂正・確認（`network-awai/awai-fs` `main` @ `3e207b9`）**
> 「マウント未実装」という先の表現は不正確でした。`network-awai/awai-fs` には **単一ドライブの無権限ループバック NFSv3 マウント（`native/mount.mts` / `AWAI-4420` S3 / PR `#45`、2,518 行・208/208 チェック通過）** が既に実装済みです。本設計（S4 / Mount v2）は、マルチエージェントの Git / worktree・`pnpm`・クロスプレーン運用を阻害する **残り 5 つのギャップ** を解消する次世代マウント仕様です。

- **対象リポジトリ:** `network-awai/awai-fs`（正本 `main` @ `3e207b9`）
- **関連仕様・実績:** `AWAI-4420`（S3 NFSv3 マウント）、`AWAI-4421`（D3 空間回収）、`AWAI-4545`（`awaifs-wal` v2 検索）、`AWAI-4571`（21mbp Thin-Controller / `gad` + Mac mini 分散）、`AWAI-2857`（Finder File Provider — 一般 Drive 専用として分離）、`ADR-0007` / `ADR-0011` / `ADR-0031` / `ADR-0093`
- **位置づけ:** 設計提案（実装・性能証明ではない。実測済み数値は `AWAI-4420` / `AWAI-4415` / `AWAI-4545` の出典を明示し、目標値は `target` / `hypothesis` として分離）

---

## 1. 現状ベースライン（`AWAI-4420` S3 実測）と 5 つの未解消ギャップ

### 実測ベースライン（`bench/RESULTS-20261211.md`、10,000 ファイル・39 MB・Apple M1 Max・Extreme SSD）

| 計測項目 | AwaiFS NFSv3 (folder) + `fsmonitor` | AwaiFS NFSv3 (disk) + `fsmonitor` | AwaiFS (`fsmonitor` なし) | APFS (plain) | APFS + built-in `fsmonitor` |
| --- | ---: | ---: | ---: | ---: | ---: |
| 暗号化 | あり | あり | あり | なし | なし |
| warm `git status --short`（clean） | **33.5 ms** | **34.0 ms** | 818.6 ms | 38.6 ms | 102.4 ms |
| warm `git status --short`（1 ファイル編集後） | 145.1 ms | 120.5 ms | 844.7 ms | **50.0 ms** | 111.7 ms |
| warm `git status --short`（10 ファイル編集後） | 328.3 ms | 163.5 ms | 854.7 ms | **54.5 ms** | 88.6 ms |

同一マウント済み暗号化ドライブ上で `awaifs ask SOCKET` 索引経路を使うと、`find` は **5.9–6.3 ms**（APFS 25.5 ms）、`grep` / `rg` は **26.8–31.5 ms**（APFS `rg` 95.8–352.1 ms / `grep` 552.3–598.2 ms）。一方、未改変の `find`/`grep`/`rg` を NFSv3 越しに流すと `1,063–3,966 ms`（APFS 比 5.8×–44× 遅い）。

### 残り 5 つの未解消ギャップ

1. **Symlink 非対応（`SYMLINK` / `READLINK` が `NFS3ERR_NOTSUPP`）**: `pnpm` の `.pnpm` 仮想ストア、`node_modules/.bin/*`、Cargo/Bazel/Nix 出力、Git 追跡 symlink が動作しない。
2. **1 mount = 1 full mutable drive（CoW overlay なし）**: worktree を増やすたびにリポジトリ本体や `node_modules` が全複製され、ディスク・索引・RAM が比例膨張する。
3. **全 `.git/index` 書込みが同期 `awaifs save` + `F_FULLFSYNC` を誘発**: `fsmonitor` 応答後に Git が約 1.1 MiB の `.git/index` を書き換えるたび、暗号化コミット＋`F_FULLFSYNC` が走り dirty `git status` が `120.5–328.3 ms` になる。
4. **`acregmin=0, acdirmin=0` 固定**: 外部コミット・破損の即時検出を優先した設定のため、未改変ツール（`find`/`rg`/`tsc`/`rustc`）の全 stat/readdir が NFSv3 + ループバック TCP を毎回往復する。
5. **macOS 専用実装**: `/sbin/mount_nfs` と Mach-O `ccgcm_*` 依存のため、Linux KVM（`gad`）での FUSE3 や Awai OS（Android 17 Cuttlefish）での `virtio-fs` にそのまま展開できない。

---

## 2. Ontology `DesignDecision`（`awai-fs.mount-v2.architecture`）

- **評価基準セット:** `design-default@2026-12-18.2`（`verified-goal-throughput: 4`, `reversibility: 3`, `canonical-source-alignment: 3`, `impact-containment: 2`, `operational-simplicity: 1`, `cost-performance: 3`、満点 `160`）
- **権限境界:** 設計・ユーザ空間実装・合成データ検証は `requiresOwner: false`。Apple 署名 / FSKit / 実ディスクフォーマット / カーネル拡張は `requiresOwner: true`（kext 自体は `AWAI-423` / `AWAI-4420` で禁止）。

| 選択肢 | goal(w4) | rev(w3) | canon(w3) | impact(w2) | simple(w1) | cost(w3) | 合計 | 判定 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **A: Layered CoW + Dual Transport（macOS NFSv3 / Linux FUSE3 / Cuttlefish `virtio-fs`）** | 9 (36) | 10 (30) | 10 (30) | 9 (18) | 7 (7) | 9 (27) | **148 / 160** | **採用**（`requiresOwner: false`） |
| D: 単一ドライブ NFSv3 への局所パッチのみ | 6 (24) | 10 (30) | 7 (21) | 8 (16) | 10 (10) | 6 (18) | 119 / 160 | 却下（worktree 重複・Linux/Android 非対応が残る） |
| B: macOS FSKit / File Provider 先行 | 5 (20) | 6 (18) | 4 (12) | 7 (14) | 5 (5) | 6 (18) | 87 / 160 | 却下（`ADR-0011` と乖離・署名ゲート依存） |
| C: macFUSE kext による共通 FUSE 化 | 7 (28) | 2 (6) | 2 (6) | 3 (6) | 6 (6) | 7 (21) | 73 / 160 | 却下（kext・低セキュリティ化禁止） |

---

## 3. 5 層 CoW マルチワークツリー・マウント構造

1 つの不変ベースと共有依存ストアを全 worktree で共有し、各エージェントの書き込みだけを極小の暗号化差分レイヤ（L3）とローカル揮発層（L4）へ閉じ込める。

```mermaid
flowchart TD
  Client["Agent / IDE / git / pnpm / rustc"] --> VFS["OS Transport (macOS NFSv3 / Linux FUSE3 / Cuttlefish virtio-fs)"]
  VFS --> Router["Mount v2 Layer Router + Whiteout + Inode Synthesizer"]
  Router --> L4["L4 Ephemeral Scratch (RW, local SSD: target/, .next/, dist/, tmp)"]
  Router --> L3["L3 Per-Worktree Delta (RW, encrypted awai-graph-v2 + whiteout)"]
  Router --> L2["L2 Dep CAS (RO, pnpm virtual store / Nix / Cargo registry, ac=60s)"]
  Router --> L1["L1 Base Repo Tree CID (RO, immutable commit snapshot, ac=60s)"]
  Router --> L0["L0 Shared Git Object Store (RO, bare/promisor + packfile cache)"]
  Router --> IDX["awaifs-wal v2 Resident Index + git fsmonitor v2 Socket"]
  IDX --> Search["~/.local/bin/{find,rg,awai-search} / Ontology SQL / Ayatori"]
```

| 層 | 内容 | モード | 永続化・キャッシュ方針 | 共有単位 |
| --- | --- | --- | --- | --- |
| **L0** | 共有 `.git/objects`（bare / promisor + commit-graph） | RO（pack 追加のみ専用経路） | 不変・`acregmin=60, acdirmin=60` | リポジトリ単位 |
| **L1** | Base Repo Tree CID（`origin/main` 等の検証済みスナップショット） | RO | 不変・`acregmin=60, acdirmin=60` | コミット CID 単位 |
| **L2** | Dep CAS（`pnpm` 仮想ストア / Nix store / Cargo registry） | RO | 不変・`acregmin=60, acdirmin=60` | ホスト全体 / Lockfile ハッシュ単位 |
| **L3** | Per-Worktree Mutable Delta + Whiteout（編集済みソース・tracked symlink） | RW | 暗号化 `awai-graph-v2`・Tier A `F_FULLFSYNC` | worktree / task 単位 |
| **L4** | Ephemeral Scratch（`.git/index`, `.git/*.lock`, `target/`, `dist/`, `.turbo/`, `node_modules/.cache`） | RW | ローカル Extreme SSD 直結（再生成可能）・Tier B | worktree / session 単位 |

---

## 4. Split Durability Tier と dirty `git status` 高速化

`AWAI-4420` で dirty `git status` が `120.5–328.3 ms` まで遅くなる主因は、Git の `.git/index` 更新（約 1.1 MiB）にまで `awaifs save` + `F_FULLFSYNC` が走ることだった。Mount v2 ではパス・属性ルールで **Tier A（Durable）** と **Tier B（Ephemeral）** を決定論的に分離する。

```mermaid
sequenceDiagram
  participant Git as "git status (fsmonitor v2)"
  participant Mnt as "Mount v2 Router"
  participant L4 as "L4 Local Scratch (Tier B)"
  participant L3 as "L3 awai-graph-v2 (Tier A)"
  Git->>Mnt: "query fsmonitor(TOKEN)"
  Mnt-->>Git: "changed paths in O(delta)"
  Git->>Mnt: "write .git/index.lock + rename .git/index"
  Mnt->>L4: "atomic rename on local SSD (no F_FULLFSYNC save)"
  L4-->>Mnt: "OK (sub-millisecond)"
  Mnt-->>Git: "NFS3_OK"
  Note over Git,L3: "Source edits / explicit fsync / snapshot-worktree-mount commit to Tier A"
  Git->>Mnt: "write src/foo.ts + fsync"
  Mnt->>L3: "encrypt + awaifs save + F_FULLFSYNC"
  L3-->>Mnt: "durable commit seq N"
  Mnt-->>Git: "OK"
```

- **Tier A（Durable）**: L3 内の通常ソースコード、tracked symlink、Git ref 更新、`snapshot-worktree-mount` 呼び出し。`awaifs save` + `F_FULLFSYNC` 完了まで絶対に `OK` を返さない（fail-closed `ENOSPC` / `EIO`）。
- **Tier B（Local Ephemeral）**: `.git/index`、`.git/*.lock`、`target/`、`dist/`、`.next/`、`.cache/`、`node_modules/.vite` 等（再生成・再導出可能なファイル）。クラッシュ時は L3 + L0 から `git reset --mixed` / 再ビルドで復元する。
- **合成 64-bit inode 安定性**: 上位 8 bit を `layerId`（0=L0, 1=L1, 2=L2, 3=L3, 4=L4）、下位 56 bit を永続テーブル ID とする。L1→L3 の copy-up 時は **同一ファイルに元の L1 由来 inode を固定マッピング（`inodeMap`）** し、エディタ・`git`・`tsc` の inode 変化検出誤動作を防ぐ。
- **Whiteout 仕様**: L1/L2 ファイルの削除・ディレクトリ置換は L3 内の専用メタデータレコード（`.awai-whiteout` ではなく **B+ 木内の型付き削除エントリ** — 通常ファイル名と衝突しない）として記録する。

---

## 5. Symlink（`NF3LNK`）とフォーマット後方互換契約

- **既存 `awai-graph-v1` の不変性保証**: `awai-disk-1` / `awai-graph-v1` の `olderProgramsRead: yes` を破壊しないため、symlink を導入するドライブのみ明示的バージョン **`awai-graph-v2`**（コミットヘッダ version `2`）へ昇格する。
- **v1 → v2 の変更点（最小差分）**:
  - leaf node の各エントリに `kind` タグを追加: `0 = regular file`, `1 = symlink`（payload は UTF-8 ターゲット文字列、最大 1,024 文字、NUL 禁止）。
  - 旧 v1 リーダーは未知の version `2` を fail-closed で拒否（サイレント破損・通常ファイル誤解釈を防止）。新 v2 リーダーは v1 と v2 の双方を透過読取する。
- **マウント層の対応**:
  - NFSv3: `NF3LNK`（type `5`）、`READLINK`（proc `5`）、`SYMLINK`（proc `10`）、`FSINFO` / `PATHCONF` で symlink フラグを有効化。
  - **脱出防止境界**: `resolve` 時、`L1`/`L2`/`L3` 内の相対 symlink がマウントルート外を指す場合でも、ホスト側の実ファイル解決は行わず生文字列を返すのみ（OS クライアント側でも `ALLOW_OUTSIDE_SYMLINK=false` モードで OSDK 境界を強制可能）。
  - **検証対象**: `pnpm install --offline` による `.pnpm` 仮想ストア展開、`node_modules/.bin/*` 実行、Git tracked symlink の `clone`/`status`/`diff`/`checkout`。

---

## 6. 検索・`git fsmonitor` v2 統合（`AWAI-4545` `awaifs-wal` v2）

- **階層共有 `FilterSlab`**:
  - L0・L1・L2 の 3+4-byte フィルタは不変なので、SHA-256 `FilterSlab` をホスト上で 1 回だけ構築し全 worktree が mmap 共有する（21mbp 実測の `4.38×` 重複排除をさらにworktree 間へ拡張）。
  - L3 の変更分（通常数十〜数百ファイル）だけをインメモリ `O(Δ)` デルタ索引として保持し、whiteout されたパスを候補結果から差し引く。
- **キャッシュ属性分離**:
  - 不変層（L0/L1/L2）は `acregmin=60, acdirmin=60`（必要に応じて NFSv3 の代わりに L2 のみ read-only bind/symlink も選択可能）、可変層（L3/L4）は `acregmin=1, acdirmin=1` + `fsmonitor` v2 通知による明示無効化とし、`tsc`/`rustc` 等の大量 `stat` 往復を抑制する。
- **ツール接続**: `~/.local/bin/{find,rg,awai-search}` がマウントポイントを検知したとき、NFSv3/FUSE3 走査ではなく直接 `awaifs-wal` v2 ソケットへ問い合わせる（`find` `5.9–6.3 ms` 帯を維持）。

---

## 7. クロスプレーン OS トランスポート設計（`ADR-0007` / `ADR-0011` / `AWAI-4571`）

共通の **Rust / Kotoba Layer Engine + `FilterSlab` Core** の上に、OS ごとに無権限・ネイティブな薄いトランスポートを載せる。

| 実行プレーン | トランスポート | 特権・署名要件 | 用途 |
| --- | --- | --- | --- |
| **macOS（`21mbp` / Mac mini）** | 無権限ループバック **NFSv3**（`127.0.0.1`、`native/mount.mts` 発展） | `sudo`・kext・署名不要 | 開発者エディタ・Thin-Controller のローカル worktree 表示 |
| **Linux KVM（`gad`）** | **FUSE3**（userspace、`allow_other` 不要）＋可能なら `FUSE_PASSTHROUGH`（L0/L2/L4） | root・kext 不要 | 大量エージェント worker のビルド・CI・テスト実行 |
| **Awai OS（Android 17 Cuttlefish）** | **`virtio-fs`**（ホスト側 `virtiofsd` に capability 限定マウント投影） | `mounts: []` を維持し、明示 OSDK grant 時のみ単一セッション RO/RW | Android ゲスト内アプリ・サンドボックスへの最小権限ファイル供給 |
| **Finder 一般 Drive（`AWAI-2857`）** | macOS **File Provider**（開発ワークツリー用途とは明確分離） | Apple 署名・entitlement 要（`requiresOwner: true`） | 非開発者の一般ファイル閲覧・退避 |

---

## 8. Palantir OSDK Ontology & Action 契約（`network-awai/awai-fs/osdk/ontology.mts` 拡張案）

RID 主キー形式は `ri.ontology.awaifs.<type>.<locator>`（最大 128 文字、コンテンツ CID `bafy...` とは厳密分離）。

### ObjectTypes（追加案）
- `WorktreeMount` (`rid`, `repoId`, `branch`, `transport`: `'nfsv3' | 'fuse3' | 'virtio-fs'`, `mountPath`, `l0Ref`, `l1BaseCid`, `l2DepCasCid`, `l3DriveId`, `l4ScratchPath`, `tierPolicyId`, `state`, `unpushedCommits`, `dirtyCount`, `mountedAt`)
- `MountLayer` (`rid`, `mountRid`, `slot`: `'L0' | 'L1' | 'L2' | 'L3' | 'L4'`, `mode`: `'ro' | 'rw'`, `cid`, `byteSize`, `dedupRatio`, `acSeconds`)
- `MountTierPolicy` (`rid`, `name`, `durableGlobs`, `ephemeralGlobs`, `allowOutsideSymlink`)
- `MountBenchRun` (`rid`, `mountRid`, `hostPlane`, `metric`, `valueState`: `'measured' | 'unknown'`, `value`, `unit`, `commitSha`, `rawDigest`)
- `MountDesignDecision` (`rid`, `decisionId`, `criteriaSetId`, `chosenOptionId`, `scoreTotal`, `inputsDigest`, `requiresOwner`)

### Actions（`VALIDATE_ONLY -> VALIDATE_AND_EXECUTE` 必須）
- `mount-worktree`: L0/L1/L2 整合・L3 復号鍵（`fd3` / keystore `ADR-0093`、プロンプト・ログ非露出）・空き容量（APFS `/` 50 GB ガード）を事前検証しマウントを起動。
- `fork-worktree-mount`: 同一 L0/L1/L2 を共有する新しい L3/L4 を **O(1)** で分岐作成（目標 `< 100 ms`、`target`）。
- `snapshot-worktree-mount`: Tier A を `F_FULLFSYNC` でコミットし、検証済み L3 CID と `MountBenchRun` を記録。
- `unmount-worktree`: dirty/in-flight 確認 → `fsmonitor`/`serve` 停止 → `umount` → 残留マウント 0 を検証。
- `reap-worktree-mount`: **`unpushedCommits === 0` かつ `dirtyCount === 0` かつ active lease なし** のときのみ L3/L4 を回収（fail-closed、保護対象データ削除禁止）。

---

## 9. 脅威モデル・`AWAI-18` 反証可能な受入基準・ロードマップ（M0–M5）

### 脅威と対策
- **鍵漏洩（`ADR-0093`）**: 鍵は `fd3` または keystore 経由でデーモンに渡し、OSDK オブジェクト・ログ・CID・`MountBenchRun` には鍵フィンガープリントのみ記録する。
- **L4 喪失**: L4 は再生成可能なファイル専用（ソースコード・未 push コミットの L4 配置をポリシーで禁止）。
- **Symlink 境界逸脱**: L1/L2/L3 内の symlink によるホストファイル読み書きを `allowOutsideSymlink=false` の検証で遮断。
- **旧リーダー破損**: `awai-graph-v2` はヘッダ version で識別し、旧 v1 バイナリは fail-closed で拒否する。
- **電源断・クラッシュ**: Tier A は `F_FULLFSYNC` 後にのみ `OK` を返す。`SIGKILL` 模擬試験で承認済み最新コミットが 100% 検証可能であることを確認する。

### 反証条件（`AWAI-18` — 満たさなければ採用見送り・公開記載）
- `pnpm install --offline` / `node_modules/.bin/*` が symlink 経由で 1 件でも失敗する
- L1→L3 copy-up で inode が変わり、`git status` やエディタが誤検知する
- `dirty` `git status`（1 ファイル編集後）が現行 `120.5–145.1 ms` から改善せず、APFS + `fsmonitor`（`111.7 ms`）を継続的に上回る
- `awaifs-wal` v2 検索で raw `rg` 比の取りこぼし（偽陰性）が 1 件でも発生する
- 3 層 `SIGKILL` 試験で承認済み Tier A データが 1 バイトでも失われる

### 段階導入ロードマップ（M0–M5）

| 段階 | スコープ | 受入検証 | ロールバック / ゲート |
| --- | --- | --- | --- |
| **M0** | 本設計書 PR（`docs/mount-v2.md`）+ `osdk/ontology.mts` 型定義・単体テスト | `pnpm --dir osdk run check` | revert で即時復帰（`requiresOwner: false`） |
| **M1** | `awai-graph-v2`（`NF3LNK` symlink）+ `native/mount.mts` `READLINK`/`SYMLINK` + `pnpm` E2E | `mount_test.py` + `pnpm install --offline` + v1 互換テスト | v1 読取不変、`awai-graph-v2` オプトイン維持 |
| **M2** | Split Durability Tier（L4 分離）+ 安定 64-bit `inodeMap` + 型付き whiteout | dirty `git status` A/B ベンチ（`bench/mount.py`）+ `SIGKILL` 試験 | 環境変数で全 Tier A モードへ切戻し可能 |
| **M3** | 5 層 CoW（L0/L1/L2 共有 + L3 分岐）+ `awaifs-wal` v2 階層 `FilterSlab` 統合 | 10 worktree 同時マウントのディスク/RSS/fork 時間実測 | 単一ドライブマウントへ切戻し可能 |
| **M4** | Linux FUSE3（`gad`）＋ `FUSE_PASSTHROUGH` 検証、次いで Cuttlefish `virtio-fs` 限定投影 | `gad` 上で worker 1 タスク完走・`mounts: []` 保全確認 | NFSv3 / 既存 sandbox 経路維持 |
| **M5** | 実測公開（`awai.network/research/storage/` 更新、生 JSON + SHA-256 + 敗北条件） | `handan-deploy-policy.mts`（deploy-gate + live HTTP probe） | 前版 Worker へ即時ロールバック |

**オーナーゲートに残る項目（`requiresOwner: true`）:** macOS File Provider / FSKit の Apple 署名・entitlement、実ディスク（`/dev/disk*`）へのフォーマット、独立第三者セキュリティ監査、有償外部クラウドの追加契約。

## M2 実装追記（AWAI-4595）

- **Split Durability Tier**: `osdk/mount-policy.mts` の `classifyMountPathTier` が対象パスを `tier-a` / `tier-b` に決定論分類する。既定では `.git/index`, `.git/index.lock`, `.git/*.lock`, `target/**`, `dist/**`, `.next/**`, `.turbo/**`, `.cache/**`, `node_modules/.cache/**`, `node_modules/.vite/**` のみ Tier B。ソースファイル、tracked symlink、` .git/refs/**`, `.git/objects/**`, `.git/HEAD`, `.git/config` を Tier B にするカスタムポリシーは検証で拒否し、分類でも Tier A に固定（fail-closed）。`..`、NUL、空パスも Tier A。
- **Mount router**: `native/mount.mts --scratch-dir <dir>`（既定は `--staging-dir/scratch`）に Tier B を置き、`awaifs save` を介さずローカル書込みと atomic rename で扱う。`.git/index.lock` から `.git/index` への rename も scratch 内で完結する。`--all-tier-a` と `AWAI_MOUNT_ALL_TIER_A=1` は全書込みを Tier A に戻すロールバック切替。ready file JSON に `allTierA`, `scratchDir`, `committedSeq` を出す。
- **安定 64-bit inode**: 上位 8 bit が `layerId`（0=L0,1=L1,2=L2,3=L3,4=L4）、下位 56 bit が単調 seq。root は従来通り `1`。`inodeMap` がパスごとに初回 inode を固定し、編集・rename・tier copy-up でも同じ inode を返す。`0` は使わない。
- **Typed whiteout**: `awai-graph-v2` leaf `kind = 2`。symlink も whiteout も無いコミットは version `1` のままバイト同一であり、`olderProgramsRead: yes` を保つ。whiteout を含む version `2` は v1-only validator が `invalid-commit` で拒否する。whiteout は `readdir` / `lookup` / `list` / `cat` / `find` / `grep` / restore のいずれにも現れない。
- **L4 喪失時**: scratch を消して再マウントすると Tier A のファイルは全て残り（0 bytes lost）、`.git/index` は `git reset --mixed` と `git status` で再導出できる。

M2 の dirty `git status` A/B 実測は `bench/RESULTS-20261221-m2.md` に記録した。M2 folder は 1-file 編集後中央値 124.7 ms、disk は 67.6 ms で、同一窓の APFS+fsmonitor 27.6 ms を上回ったため、AWAI-18 反証条件は未達である。Tier-A baseline との比較と生 JSONL の SHA-256 は同ファイルに記載した。

## M3 実装追記（AWAI-4595）

- **5層 CoW ルータ**: `native/mount.mts --base-drive <path> --base-key <path>`（L1 不変ベース、読取専用）、`--git-objects-dir <path>`（L0 共有 git objects）、`--dep-cas-dir <path>`（L2 共有依存 CAS、読取専用）、既存の drive/key（L3 per-worktree 暗号化デルタ）、既存の `--scratch-dir`（L4 Tier B）。解決順序は L4 -> L3 -> L3 typed whiteout -> L2 -> L1 -> L0。`--base-drive` 等を省略すると M2 の単一ドライブ動作をそのまま保つ。
- **Copy-up と inode 安定性**: L1 ファイルへの初回書込みで内容を L3 へコピーアップし、元の 64-bit inode を `inodeMap` に固定したまま layer を L3 へ移す。編集前後の inode は同一である。
- **Whiteout の永続化**: L1/L2 ファイルの削除は L3 に typed whiteout（`kind = 2`）を記録し、再マウント後も隠れるよう L3 drive の隣に `drive.whiteouts.json` サイドカーへ Tier A で永続化する（`F_FULLFSYNC` 後に atomic rename）。再作成で whiteout は消える。L1/L2 本体は変更されない。
- **階層 `FilterSlab`**: `native/filter-slab.mts` が 3-byte + 4-byte gram フィルタを SHA-256 キーで重複排除する不変 slab を L1+L2 共有分として 1 つ保持し、L3 のコピーアップと whiteout を `O(差分)` のインメモリ索引で overlay する。`--search-socket` 経由で `find` / `grep` を提供し、候補は実内容で検証するため取りこぼし（偽陰性）は 0 である（`bench/worktree_cow.py` で `rg` と完全一致を確認）。
- **worktree 制御**: `native/worktree-ctl.mts` が `VALIDATE_ONLY -> VALIDATE_AND_EXECUTE` の二相で `mount-worktree`、`fork-worktree-mount`、`snapshot-worktree-mount`、`unmount-worktree`、`reap-worktree-mount` を実行する。fork は新規 L3 drive の format と L4 作成のみで `O(1)` であり、reap は `unpushedCommits === 0 && dirtyCount === 0 && activeLeaseCount === 0` のときだけ実行する（fail-closed）。生の鍵バイトはログにも receipt にも出さない（ADR-0093）。

M3 の 10 worktree 同時実測は `bench/RESULTS-20261221-m3.md` に記録した。

## M3.5 実装追記（AWAI-4595、folder-format L3 差分既定・共有マルチマウントハブ・共有 FilterSlab）

- **Folder-format L3 delta が既定**: `worktree-ctl.mts fork-worktree-mount` の `--delta-format` は既定で `folder` であり、固定 32 MiB `awai-disk-1` イメージを割り当てない空の暗号化フォルダドライブ（`blocks/`）を初期化する。`--delta-format disk --delta-size-mb <n>` は明示的なオプトインとして残る。フォルダ差分でも copy-up の 64-bit inode 固定、型付き whiteout（`kind = 2`）と Tier A サイドカー（`<drive>.whiteouts.json`、fsync + atomic rename）、remount 永続化、`snapshot-worktree-mount` の `F_FULLFSYNC`、fail-closed な `reap-worktree-mount`（`unpushedCommits === 0 && dirtyCount === 0 && activeLeaseCount === 0`）は M3 と同一である。
- **共有マルチマウントハブ** (`native/mount-hub.mts`): 単一 Node プロセスが ONE shared RO L1 `awaifs serve` 子プロセス、ONE shared RO L0/L2 キャッシュ、ONE shared immutable L1+L2 `FilterSlab`（SHA-256 ヘッダ付き決定的 `.slab` キャッシュ、読み込み時に fail-closed 検証）を保持し、`worktree-ctl.mts --hub-socket <path>` 経由の `attach-worktree` / `detach-worktree` / `stats` で N 個の独立したループバック NFSv3 マウント（`127.0.0.1:<port_i>`）を公開する。各マウントは独自の folder-format L3 差分、L4 Tier B スクラッチ、`O(Δ)` 差分フィルタオーバレイ、`fsmonitor` / 検索エンドポイントを持つ。M2/M3 の単一マウント CLI フラグは 100% 後方互換である。
- **共有 `FilterSlab` の統計**: `sharedSlabInstances`, `mountedWorktrees`, `sharedEntries`, `sharedUniqueFilters`, `sharedDedupHits`, `intraSlabDedupRatio`, `sharedSlabBytes`, `deltaEntries`, `whiteouts`, `effectiveEntries` が hub `stats` と各マウント `--search-socket` の `stats` で得られる。`.slab` のタンパー・破損は SHA-256 ダイジェスト不一致で fail-closed に拒否され、クリーンに再構築される。未改変 L1、copy-up 済み L3（旧内容なし・新内容あり）、新規 L3 ファイル、whiteout 削除済み L1 ファイルの全てで raw `rg -l -F` に対して偽陰性 0 を維持する。
- **実測**: 二規模（Dataset A は M3 と同一の 72 ファイル共有データセット、Dataset B は realistic な 15–25 MiB 規模の共有 L1+L2 に対する 10 worktree 同時実行）の数値を `bench/RESULTS-20261221-m35.md` に記録し、本書から相互リンクする。

## M4 実装追記（AWAI-4595、gad Linux FUSE3 + FUSE_PASSTHROUGH probe + fail-closed virtio-fs 投影）

- **Linux FUSE3 ルートレスアダプタ** (`native/fuse3/fuse3-proxy.c` + `native/fuse3/fusermount-parent.py`): fusermount3 の `_FUSE_COMMFD` SCM_RIGHTS ハンドオフで `/dev/fuse` fd を受け取り、カーネル FUSE プロトコル 7.45 を Unix ソケット上の JSON ライン RPC に変換して M3.5 の正本ハブ (`native/mount-hub.mts` / `native/mount.mts --transport fuse3`) へ転送する薄い変換層。状態は持たず、5 層 CoW・64-bit inode 固定・型付き whiteout (`kind = 2`) + Tier A サイドカー・L4 Tier B・FilterSlab 検索の意味論は NFSv3 経路と同一である。STATX (op 52) を含む全操作 (lookup/getattr/setattr/readdir/readlink/open/read/write/create/unlink/mkdir/rmdir/rename/link/symlink/fsync) を実装する。カーネル nodeid は安定 64-bit inode からセッション内連番へマッピングする (カーネル 7.x が大きな nodeid の lookup/getattr を ESTALE で拒否するため)。
- **FUSE_PASSTHROUGH**: `FUSE_DEV_IOC_BACKING_OPEN` を実行時に probe し、正確な errno と判定を報告する。gad カーネル 7.0.0-38 は 6.9 以上で `/dev/fuse` + fusermount3 を備えるが、暗号化 CoW コアにはホスト backing file が無く、ライブマウント fd + CAP_SYS_ADMIN の証明が無いため **`rootless-cap gated` / NOT SHOWN** と開示する (AWAI-18)。偽装しない。
- **virtio-fs fail-closed コントローラ** (`native/virtiofs-ctl.mts`): OSDK `VirtioFsProjectionGrant` の `VALIDATE_ONLY -> VALIDATE_AND_EXECUTE` 検証 (TTL <= 3600、`allowOutsideSymlink=false`、所有 org のみ、`kotoba-lang/hikari-baito-ludo` 除外、機密パス・生秘密の拒否) を通過した単一の検証済み FUSE3 マウント worktree のみを、隔離された `virtiofsd` vhost-user ソケット (`--readonly` は ro grant) へ投影する。revoke はデーモン終了・ソケット・state file 削除と `mounts: []` 復元の検証まで行う。デフォルトの Cuttlefish / sandbox 起動は `mounts: []` を厳守する (ADR-0007 / ADR-0011)。ライブ `awai-vm-os` には一切触れない。
- **OSDK 拡張** (`osdk/ontology.mts`、`osdk/mount-policy.mts`、再生成 SDK): `TransportCapabilityProbe` / `VirtioFsProjectionGrant` と `probe-transport-capabilities` / `grant-virtiofs-projection` / `revoke-virtiofs-projection`、設計判断 `awai-fs.mount-v2.m4-fuse3-virtiofs` (149/160)。
- **Linux 検証用 awaifs ラッパー** (`native/awaifs-cljc.mts` + `native/awaifs-cljc-helper.cljs`): x86_64 seed amu は gad の seccomp プロファイル下でファイルを読めず (検証済み `seed: E3`)、macOS seed は aarch64-macos のみを対象とするため、バイト互換な CLJC 参照実装 (`src/awai/graph/{drive,saver}.cljc`、`native/compare.cljs` で証明済み) の上に正確な awaifs CLI (save/save-dir/list/cat/verify/serve/ask) を実装し、Linux トランスポートを実コアで検証できるようにした。macOS のネイティブバイナリを置き換えるものではない。
- **実測**: gad カーネル 7.0.0-38-generic、FUSE3 ライブテスト (`native/m4_fuse3_test.py`) の 20 ok / 5 BAD (失敗項目は symlink exec の harness 側 EEXIST と git init/add/commit/status/diff の未完走を理由と共に開示)、attach 中央値 5347.4 ms (高負荷下、CLJC ラッパー経由)、FilterSlab 偽陰性 0、生 JSONL (`bench/results-20261221/fuse3-gad-m4.jsonl`、SHA-256 `468104b5fee0bdd0ddae8bbf39c054a042e20b4a8afbf8cb052e6ffea44f983b`) と詳細を `bench/RESULTS-20261221-m4.md` に記録し、本書から相互リンクする。git E2E 遅延と crosvm ゲスト検証は NOT SHOWN である。

## M4.5 実装追記（AWAI-4595、gad Linux FUSE3 git E2E・symlink-exec 修正）

- **Linux バックエンド**: ネイティブ x86_64 Amu ビルドは引き続き不可（gad の seccomp 下で `seed: E3 cannot read input file`、Linux x86_64 `amu` チェックアウトが gad 上に存在しない）。正直に **`fast-resident-node-crypto`** と標記する。CLJC 参照実装を常駐 Node プロセスで提供し、`mount.mts` の `flushPaths` は常駐 `serve` 子プロセスへの `ask save`（ヘルパーの `serve-save`）経由でコミットし、常駐が無い場合（macOS ネイティブ等）は従来の新規 `save` プロセスへフォールバックする。ヘルパーに `read-session` フレーミング（8 バイト little-endian 長、失敗時 -1）も実装した。
- **symlink exec 修正**: プロキシが FUSE_SYMLINK のワイヤ順序（名前→対象）を逆に読み、対象名でリンクを作っていたため実名が EEXIST になっていた。加えて `saver/source-of` がモードを落とし、`save-dir` 保存時に実行ビット（0755→0644）が消えていた。両者を修正（`native/fuse3/fuse3-proxy.c`、`src/awai/graph/saver.cljc`）。
- **git E2E 修正**: WRITE の固定 8 KiB スタックバッファ切り捨てによる EIO（`copy-fd` 失敗）をヒープ整形で解消、xattr 応答を ENODATA (-61) へ、RENAME/RENAME2 の `newdir` を正しく転送、INIT をカーネルマイナー 7.39 へ交渉。コミットは CREATE/WRITE/FSYNC ごとにフルコミットせず、detach（`stop()`）時に dirty 一括フラッシュする（クラッシュ耐性とのトレードオフを RESULTS に明記。NFSv3 の即時コミットは不変）。
- **実測**: gad カーネル 7.0.0-38-generic、FUSE3 ライブテスト (`native/m4_fuse3_test.py`、26 チェック) の **26 ok / 0 BAD**（M4 は 20 ok / 5 BAD）、attach 中央値 4980.8 ms（M4 5347.4 ms）、`git status --porcelain` clean 16.9 ms / 1 ファイル編集 dirty 18.7 ms（単一サンプル、同窓 tmpfs/ext4 ベースラインは未計測で `unknown`）、FilterSlab 検索中央値 0.35 ms・偽陰性 0。生 JSONL は `bench/results-20261221/fuse3-gad-m45.jsonl`（SHA-256 `1da9958371fb9dc775fd26969aedb218c187c563201b834af06aaeb3240d4ef2`）、詳細は `bench/RESULTS-20261221-m45.md`。`FUSE_PASSTHROUGH` は `rootless-cap gated` / NOT SHOWN のまま、crosvm ゲスト検証も NOT SHOWN のままである。
