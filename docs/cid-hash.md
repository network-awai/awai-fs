# CID hash for WNFS blocks: BLAKE3 vs SHA-256 (AWAI-3394)

Status: **the default for newly written block CIDs is SHA-256, by owner decision of 2026-11-18** (AWAI-3394; before this the
default was BLAKE3 and SHA-256 was opt-in). BLAKE3 stays available (`:cid-hash :blake3`) and readable. Measurements are observations on one machine, not thresholds
(`bench/RESULTS-20261118.md`, `bench/results-20261118/`).

## What the choice affects (and what it does not)

`wnfs-cljc` uses a hash in three different places. Only the first is in scope here.

| place | hash today | affected by this choice? |
|---|---|---|
| **block CID** (multihash of each ciphertext block, node block, forest root) | BLAKE3-256 (multihash 30); SHA-256 (18) is admitted for reading | **yes** |
| HAMT label hash (`hash-label`, nibbles of the private-forest key) | BLAKE3 | no — part of the WNFS format (upstream rs-wnfs); stays BLAKE3 |
| key derivation (`derive-key`, ratchet, temporal/snapshot keys) | BLAKE3 `derive_key` | no — cryptographic format; stays BLAKE3 |

So "use SHA-256" means: **new block CIDs are `sha2-256`**. Forest values (the CID multivalues) change with it, so the
forest and node CIDs differ from a BLAKE3 run of the same content.

## Implementation

- `blocks/cid-of codec bytes [hash]` with `hash` = `:sha256` (**default**) or `:blake3`.
- `blocks/disk-store root {:cid-hash :blake3}` writes new blocks with BLAKE3 CIDs; the default writes SHA-256. **Reads verify either**, so one
  store can hold both and a reader needs no flag (tests: one store reading a BLAKE3 tree and a SHA-256 tree).
- `verify-block`, `forest/raw-cid`, `admit-cid` already admitted both multihashes; nothing else changed.
- Tests (`sha256_test.cljc`): multihash selection, round trip via eager and lazy forest readers and through a CARv1
  pack, mixed store, tampered block refused. Existing tests, including the upstream 79-label corpus (BLAKE3), unchanged.

## End to end (one 1,073,577,984-byte file, one run each)

CPU time fell (seal user 74 → 66 s, read user 71 → 56 s) but **wall time did not improve measurably** (seal 138 → 160 s, read
73 → 73 s): the runs were on a machine shared with other agents, so wall time is noisy, and per-block labels
(≈ 37 s for 4096 blocks), the forest build and disk I/O dominate. Hashing is therefore not the end-to-end bottleneck at this
size any more; the SHA-256 option mainly removes the Yataverse blocker and makes the hash cost negligible, rather than
making the whole pipeline faster. Single runs, no variance estimate.

## Upstream check (rs-wnfs 0.3.0, local dated oracle, 2026-11-18)

Question: does upstream `wnfs` 0.3.0 (revision `80d542827f742274aed2d7103c3385a104b299f6`) work with SHA-256 block CIDs?
**Yes, without any change to rs-wnfs.** `BlockStore::create_cid` is a per-store hook (the default is BLAKE3, but the
trait documents "blocks generated from other clients with differently configured hashing functions"), and reading
resolves blocks by CID through the store without assuming a hash. The oracle (`test/corpus/sha256-rust-oracle.rs.txt`,
`...Cargo.toml.txt`) is a `DiskStore` that overrides `create_cid` with SHA-256 (multihash 0x12). Fixture: a synthetic
private tree, `["資料","big.bin"]` of 600,000 bytes (3 external blocks), fixed RNG seed; no owner key, no live volume.

| direction | BLAKE3 CIDs | SHA-256 CIDs |
|---|---|---|
| rs-wnfs writes → rs-wnfs reads | ok (multihash 30) | ok (multihash 18); a store whose `create_cid` is BLAKE3 also reads it |
| rs-wnfs writes → **CLJC reads** (`open-forest`) | ok | ok |
| **CLJC writes** → rs-wnfs reads | ok | ok |
| content SHA-256 (all 6 reads) | `3eec6f2d…bc7e0` | `3eec6f2d…bc7e0` (same file) |
| negative control: one bit flipped in a ciphertext block | — | rs-wnfs refuses (`aead::Error`) |

Notes. rs-wnfs does not itself check that a block hashes to its CID on read; that is the store's job (this
implementation's `verify-block` does). Build detail: `cid 0.10.1` needs `core2 0.4.0`, which is **yanked** on crates.io, so
the oracle was built with rs-wnfs's own `Cargo.lock` (rustc 1.99.1). The oracle is a one-off local measurement: it is not
part of `pnpm test`, CI, build or packaging. `forest-storage`/CI are unaffected.
What this does **not** show: a SHA-256 forest in a production rs-wnfs deployment (their default store writes BLAKE3),
other upstream consumers (wnfs-wasm, other clients), or Yataverse/app-drive admission (separate open items below).

## Comparison

| axis | BLAKE3 (default) | SHA-256 | evidence |
|---|---|---|---|
| CID computation, 262,144-byte block, Uint8Array, node | ≈ 53–62 MiB/s (pure JS, `@noble/hashes`) | **≈ 1100 MiB/s** (`node:crypto`) | B5u / B5s; earlier raw SHA-256 597–1543 MiB/s |
| 1,073,577,984 B end to end (single run each, shared machine) | seal 138 s wall / 74 s user CPU; read 73 s wall / 71 s user | seal 160 s wall / **66 s** user; read 73 s wall / **56 s** user; peak RSS 174 / 184 MB; SHA-256 of the file matches | `results-20261118/e2e-max`, `e2e-sha` |
| WebView | no native BLAKE3 (JS or Wasm only) | WebCrypto `subtle.digest` is native | not measured in a WebView |
| **Yataverse Drive pack parser** | **not admitted** (SHA-256 CAR links only; app-drive #9: "needs BLAKE3 CID admission before a production cutover") | **admitted today** | AWAI-3399, app-drive #9 |
| pack id and receipts | pack id is SHA-256 of the whole CAR (already) | same | `sync.js`, receipt design |
| CARv2 index (in `awai.fs.car` and `awai.wnfs.pack-v2`) | legacy `carv2-encode` stays SHA-256-only for byte compatibility; additive standard IPLD `0x0401` multi-bucket codec (`carv2-encode-multihash`, `pack-v2/write-carv2-pack!`, `pack-v2/open-carv2-pack-range`) indexes both `0x12` SHA2-256 and `0x1e` BLAKE3-256 | supported in both legacy single-hash and standard IPLD `0x0401` multi-hash Range packs | `src/awai/fs/car.cljc`, `src/awai/wnfs/pack_v2.cljc`, `test/awai/wnfs/pack_v2_test.cljc` |
| upstream compatibility (rs-wnfs 0.3.0 oracle) | corpus is BLAKE3: bytes and CIDs identical | forest/node CIDs differ by construction (not in the upstream corpus). **rs-wnfs 0.3.0 reads and writes SHA-256-CID forests, and interoperates both ways with this implementation** (checked, see "Upstream check"); no upstream change needed | `bench/results-20261118/rs-wnfs-sha256/` |
| existing data | all existing WNFS candidates use BLAKE3 | new data only; old BLAKE3 data stays readable (copy-only migration, nothing rewritten) | `sha256_test` mixed store |
| security | BLAKE3-256, 256-bit | SHA-256, 256-bit; both collision/preimage-resistant at this size | — |
| second hash dependency | needed anyway for labels and key derivation | adds no new dependency (node/WebCrypto) | — |

## Options

1. **Keep BLAKE3** and make Yataverse admit BLAKE3 CID links (and a BLAKE3 CAR index for range reads). Matches the
   upstream corpus; keeps the JS CID cost; needs a service change before any cutover.
2. **New blocks use SHA-256** (this change, opt-in). Removes the Yataverse blocker without a service change, makes
   CID computation ~20× faster, and removes the need for a BLAKE3 CAR index. Costs: new forests are not byte-identical to
   the upstream corpus, and upstream interoperability of SHA-256-CID forests must be checked before relying on it.
3. **Admit both everywhere** (readers already do): choose per snapshot with a version field, as AWAI-3399 proposes
   ("one versioned pack/receipt contract"). Needs a version marker in the capsule/receipt (owned by AWAI-3399, not here).

## Decision and what it means

Owner decision 2026-11-18: change the default to SHA-256 (option 2). Consequences, stated plainly:

- **New data**: every newly written block CID is `sha2-256` unless a store is opened with `:cid-hash :blake3`.
- **Existing data**: unchanged and readable (readers verify both). Nothing is rewritten; any move is a copy.
- **Upstream corpus tests** now pass `:blake3` explicitly (the upstream rs-wnfs corpus is BLAKE3); they still match byte for byte.
- **app-drive** pins an apex revision and has its own browser codec; it keeps its current behaviour until it bumps the pin
  and confirms its codec (AWAI-3390 / AWAI-3399). A version marker per snapshot is AWAI-3399's decision.
- **Yataverse** already admits SHA-256 CID links; raw and dag-cbor (0x71) with the same limits is still to be confirmed.

## Recommendation before the decision (kept for the record)

Option 2 as an opt-in profile now, with option 3's version marker decided in AWAI-3399. The default stays BLAKE3 until
the owner decides and the open check below is done.

## Open items before changing any default

- Browser worker (`app-drive` platform codec): confirm it builds and verifies SHA-256 CIDs the same way; not read here.
- Yataverse: confirm the Drive pack parser admits SHA-256 links to **raw and dag-cbor (0x71)** blocks with the same
  size limits, and that receipts bind the pack digest the same way.
- Measure SHA-256 CID cost in Android WebView and WKWebView (WebCrypto), and BLAKE3 Wasm for option 1.

## CARv2 `MultihashIndexSorted (0x0401)` multi-hash & Range pack profile (AWAI-4435)

Status: **implemented additive SDK profile** (verified on synthetic SHA-256, BLAKE3, and mixed fixtures in `test/awai/wnfs/pack_v2_test.cljc`; not a production rollout claim and does not change live Awai Drive/AwaiVol or CARv1 defaults).

### Pack profiles side by side

| profile | namespaces / entry points | index wire layout | multihash support | backward compatibility |
|---|---|---|---|---|
| **CARv1 pack** (existing default) | `awai.wnfs.pack/write-pack!`, `open-pack` | none (linear scan of local file) | `sha2-256` (`0x12`) and `blake3-256` (`0x1e`) | 100% unchanged |
| **Legacy single-hash CARv2** (existing) | `awai.fs.car/carv2-encode`, `carv2-decode`, `parse-cid` | compact single-bucket `varint(0x0401) + u64le(0x12) + u32le(40) + u64le(count) + entries` (omits `num-codes` and `num-widths`) | `sha2-256` (`0x12`) only | 100% preserved byte-for-byte |
| **Standard IPLD `0x0401` multi-hash CARv2 + Range pack** (additive) | `awai.fs.car/carv2-encode-multihash`, `carv2-decode-multihash`, `encode-multihash-index`, `decode-multihash-index`, `parse-carv2-header` (or `:index-format :ipld-0x0401`); `awai.wnfs.pack-v2/write-carv2-pack!`, `open-carv2-pack-range` | standard IPLD `0x0401` (`go-car` / `@ipld/car` / `KOTOBA-984` / `app-itonami-yataverse`): `uvarint(0x0401) + u32le(num-codes)` + buckets strictly ascending by `mh-code`, each `u64le(mh-code) + u32le(1) + u32le(40) + u64le(runLenBytes)` where `runLenBytes = 40 * count` + entries (`32B digest + u64le payload-offset`) sorted strictly ascending lexicographically by digest | `sha2-256` (`0x12`), `blake3-256` (`0x1e`), and mixed (`0x12` bucket before `0x1e` bucket) | additive; fails closed on non-zero `characteristics`, `num-codes == 0`, unknown/unsorted/duplicate `mh-code`, `width != 40`, `runLenBytes == 0` or `runLenBytes % 40 != 0`, unsorted/duplicate digests, truncation, trailing bytes, or oversized Range responses |

`pack-v2/open-carv2-pack-range` takes a caller-supplied synchronous `(range-get start end)` returning `[start, end)` and fetches only:
1. the 51-byte CARv2 pragma + header (`[0, 51)`), enforcing `characteristics == 0`,
2. the bounded `0x0401` index (`[index-offset, total-size)`), respecting `:max-index-bytes` and `:max-records`,
3. the bounded CARv1 header (`[data-offset, data-offset + first-block-offset)`), validating `trusted-root`, and
4. on demand, each requested block frame by `(payload-offset, frame-bound)`, rehashing and verifying every block against its CIDv1 digest (`sha2-256` or `blake3-256`) fail-closed before returning bytes to `wire/open-forest`, `wire/load-forest`, `private-node/resolve-node`, or `private-node/stream-file`.

### `go-car` `runLenBytes` wire format vs `ipld.io` prose erratum

The `ipld.io` CARv2 prose spec has a known erratum describing the per-width-bucket `u64le` header field as entry `count`, whereas the reference Go implementation (`ipld/go-car` `v2/index/indexsorted.go` L58: `binary.Write(w, LE, int64(len(s.index)))`), `@ipld/car`, `KOTOBA-984`, and `app-itonami-yataverse` (`src/snapshot-v2/carv2.mts`) all write **`runLenBytes = width * count`** (`40 * count` for 32-byte digests + 8-byte `u64le` offsets).

- Standard IPLD `0x0401` multi-hash codec (`encode-multihash-index`, `decode-multihash-index`, `carv2-encode-multihash`, `carv2-decode-multihash`, `pack_v2.cljc`): emits and enforces **`u64le(runLenBytes)`** (`40 * count`), failing closed whenever `runLenBytes == 0`, `runLenBytes % 40 != 0`, or buffer bounds are exceeded.
- Legacy single-hash SHA-256 codec (`carv2-encode`, `carv2-decode`, `build-index-section` in `src/awai/fs/car.cljc`): preserved untouched (`u32le(40) + u64le(count)`, omitting `num-codes` and `num-widths`) for existing single-hash SHA-256 callers.

### Cross-repo golden standard IPLD `0x0401` multi-bucket vectors

1. **Cross-repo 870-byte mixed SHA-256 + BLAKE3 golden vector** (byte-for-byte identical to `app-itonami-yataverse` PR #401, pinned in `test/awai/wnfs/pack_v2_test.cljc` `cross-repo-yataverse-870b-golden-vector`):
   - Root DAG-CBOR block (`codec = 0x71`, `mh = 0x12`): `{"blake3_links": [link(b1), link(b3)], "schema": "awai.carv2-multihash.golden/v1", "sha256_links": [link(b0), link(b2)]}` -> `bafyreie25npnqsfkt7jgpaill4pl5feci5k7dgpbgmkbujugyisyuwq4ii`
   - Blocks in write-locality order (`root`, `b0`, `b1`, `b2`, `b3`):
     - `b0` (`sha2-256` of `"awai-fs/sha256-block-0"`): `bafkreigmwem2455erd6qdqdjjrexhr6ys3ik3h2u5cy4h5m6kw6ggjhkl4`
     - `b1` (`blake3-256` of `"awai-fs/blake3-block-0"`): `bafkr4iemlekvqnlmokjxf4ujno4f3pekuujiwpehugrm44nizidxeds4ru`
     - `b2` (`sha2-256` of `"awai-fs/sha256-block-1"`): `bafkreid4nwsukze6cm2snpy6m5r736zrhygul3oppy7aek62d77osgwitu`
     - `b3` (`blake3-256` of `"awai-fs/blake3-block-1"`): `bafkr4idad4zom5u7pus7xb3wxrm6zyqz72ndemab6c2zznmwqqhxahfxgm`
   - Layout: **870 bytes** total = 51B CARv2 pragma+header (`data-offset=51`, `data-size=565`, `index-offset=616`, `characteristics=0`) + 565B CARv1 payload + 254B `0x0401` index (`num-codes=2`: bucket `0x12` with `runLenBytes=120` [3 entries, 144B] followed by bucket `0x1e` with `runLenBytes=80` [2 entries, 104B], prefixed by 6B).
   - 254-byte `0x0401` index SHA-256: `880581688409b15fc05f3d961503f1105825e4fe5e5ae86932e50fecbb713555`
   - 870-byte full CARv2 archive SHA-256: `1663465bf0e4454d35f857ece49df364324bc45ec5cc6c4a314878867ddda64b`

2. **Minimal 3-block unsorted-input golden vector** (pinned in `test/awai/wnfs/pack_v2_test.cljc` `standard-ipld-0x0401-multihash-golden-vector`, input order `c-b3`, `c-s2`, `c-s1`, root `[c-s1]`):
   - `c-s1` (`sha2-256` of `"awai-carv2-golden-sha256-a"`): `bafkreifzqvidis6ncjcsbl7xut6f6l4ygt7zm4kohm7oaxpwvnysxdum2a`
   - `c-s2` (`sha2-256` of `"awai-carv2-golden-sha256-b"`): `bafkreiatvuy6h7icuqjpjupsoebgto5yaiwwtsqjmnnv3egqtyoh437hpy`
   - `c-b3` (`blake3-256` of `"awai-carv2-golden-blake3-c"`): `bafkr4iaqd53vjocqnisfvyoe2it4pplj4hovghcatqdnx737jlbqejxtlu`
   - Layout: **473 bytes** total = 51B CARv2 pragma+header (`data-offset=51`, `data-size=248`, `index-offset=299`, `characteristics=0`) + 248B CARv1 payload + 174B `0x0401` index (`num-codes=2`: bucket `0x12` with `runLenBytes=80` [2 entries, 104B] followed by bucket `0x1e` with `runLenBytes=40` [1 entry, 64B], prefixed by `[0x81 0x08 0x02 0x00 0x00 0x00]` [6B]).
   - 51-byte header hex: `0aa16776657273696f6e02000000000000000000000000000000003300000000000000f8000000000000002b01000000000000`
   - 174-byte `0x0401` index SHA-256: `2b9f19d6f28e3f6c7cbfbef9d85574f7a52f09b6b68962d42cacd052b3d4b17b`
   - 473-byte full CARv2 pack SHA-256: `e048ffd25eac66d7ca86c7c198e7de490d890babd35a930ff42556cc47997366`
