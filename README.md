# AwaiFS WNFS SDK

This package owns the WNFS private tree and its CAR framing interface. This
checkout preserves the WNFS component's history from
[network-awai-apex](https://github.com/network-awai/network-awai-apex/tree/45b97229d459701c40eee4e1c830380bc7970981/otehon/wnfs-cljc).
`src/awai/fs/car.cljc` is the unchanged CAR codec from that revision.

Run `pnpm install --frozen-lockfile --ignore-scripts` and `pnpm test` in this checkout. The WNFS
custody adapter requires the separate Awai owner-store and pinned Kotoba
envelope. Its cross-package release checks remain with those consumers.
Awai Network transport, live volume lifecycle and deployment remain in apex.

## Implementation profile

Owner decisions (2026-11-16): implement in `.cljc`, targeting upstream
`wnfs 0.3.0`, revision `80d542827f742274aed2d7103c3385a104b299f6`,
private node version `1.0.0`. Rust is a dated local interoperability oracle,
not a build, CI, packaging or product runtime dependency. No automatic version
fallback is allowed. See `source-lock.json` and the synthetic corpus.

The public design reference is `wnfs-wg/spec` revision
`5229f36dc023904bb5c71eea3cc56b4fd5fbbe13`. Its node `0.2.0`, ratchet
carry, counter encoding and key-role descriptions differ from this selected
implementation profile. Proposed corrections and non-normative compatibility
notes: https://github.com/wnfs-wg/spec/pull/81 . The proposed spec PR does not
change this project's selected target. In particular, we use 24-byte XChaCha
nonces; 12-byte nonces are refused.

## Implemented path

- Degree-16 HAMT/multivalue, canonical DAG-CBOR, CID verification, sorted unique
  ciphertext references and immutable loose blocks. The upstream 79-label
  corpus matches every node byte and CID.
- Skip-ratchet state, epoch carries and bounded skipping, temporal and snapshot
  key derivation, upstream LE/odd hash-to-prime, RSA name accumulation,
  AES-256-KWP and XChaCha20-Poly1305. Independent vectors cover keys, ratchets,
  accumulator commitments and ciphertext bytes.
- Private file/directory/header serialization and reading. Headers use temporal
  keys; content uses snapshot keys. A snapshot-only traversal obtains no header
  or ratchet. Names, hierarchy, metadata and file content are encrypted.
- Inline and external content, empty files, bounded streaming block sources,
  directory traversal, typed version/variant/key/link rejection and missing or
  corrupt block rejection. A fresh root uses fresh keys; an old capability
  cannot read that new forest. This is not a distributed revocation protocol.
- Ciphertext Pack storage via **CARv1**, framed with the existing owning
  `awai.fs.car` codec. The bounded reader preserves BLAKE3/SHA-256 CID bytes,
  verifies each requested block, and refuses a different trusted root,
  duplicates, invalid extents and unknown hashes. This adapter does not use
  the existing SHA-256-only CARv2 index or alter it to reinterpret BLAKE3 IDs.
- `batch-store/batch-store`: an alternative to `blocks/disk-store` with the same
  block bytes and CIDs. It makes up to 64 MiB of blocks durable with 2 fsyncs
  instead of 2 per block; nothing is durable until `:commit` returns.
  `seal-tree` commits before it returns. `disk-store` stays the default.
- Existing Kotoba hybrid owner envelope and sealed identity custody wrap the
  root capability **outside** WNFS bytes (`custody.cljc`). No new identity,
  unlock secret store or consent broker is introduced. The caller supplies
  the trusted owner identity and root object ID; there is no newest-root
  discovery, implicit rollback or ambient-key fallback.

Entry points: `private-tree/seal-tree`, `wire/load-forest`,
`private-node/resolve-node`, `private-node/stream-file`, `pack/write-pack!`,
`pack/open-pack`, `custody/seal-root!` and `custody/open-root`.
`private-tree/byte-source` and `private-node/read-file` are bounded convenience
APIs; use the block source and streaming consumer for larger inputs. Streamed
plaintext is available to the authorized caller as blocks verify; a caller
publishing a whole-file export must stage it until verification completes.

- `awai.graph.drive`: the separate `awai-graph-v1` format for one owner's own
  storage, with partial updates, history and no 1,000-file limit. See
  `docs/awai-graph-v1.md`. No product uses it yet.

## Bounds and remaining qualification

This Otehon profile admits raw/DAG-CBOR CIDv1 with BLAKE3-256/SHA-256.
Max block plaintext is 262104 bytes, ciphertext is 262144. Tree ingestion is
bounded to 1000 supplied paths and depth 64; traversal depth is 128. A file has
at most 4096 external blocks; a CAR has at most 10000 blocks and 256 MiB.
The in-memory `read-file` convenience API is limited to 64 MiB. These are
resource admission bounds, not production performance acceptance thresholds.
Unknown formats and unsupported ranges fail rather than changing identity.
New blocks get **SHA-256** CIDs by default (owner decision 2026-11-18, AWAI-3394; `disk-store root {:cid-hash :blake3}`
keeps BLAKE3). Readers verify both multihashes. HAMT label hashing and key derivation stay BLAKE3 (format). The upstream
corpus is BLAKE3, so its tests pass `:blake3`. See `docs/cid-hash.md` (including the rs-wnfs 0.3.0 interoperability check).
Per-file and forest bounds (`model/max-file-blocks` 65536 ≈ 16 GiB, `max-forest-records` 100000 for the builder) are
resource admission bounds, not format limits; forests above the eager loader's 10000 records are read with the lazy
`wire/open-forest` (no record bound, path-local validation only; see its docstring and `bench/RESULTS-20261118.md`).
Large payloads should use the `Uint8Array` paths (`private-tree/u8-source`, `private-tree/file-source`,
`:get-u8` on stores and packs, `stream-file`): they produce the same bytes as the vector API without converting
each block to a vector of integers (AWAI-3378; measurements in `bench/RESULTS-20261118.md`).

RSA arithmetic/primality uses pinned providers on the hosted Otehon path;
it is not a constant-time Native artifact or a production security review.
Primality is probabilistic. Accumulator setup is caller-supplied; tests use
only synthetic upstream RSA-challenge fixtures. Membership/multi-batch proofs,
writer authority/fencing, latest-revision seeking/history validation, automatic
in-place updates, multi-user sharing/revocation, public UnixFS import/export,
remote node retention/repair, backend rehydration, CARv2 indexed placement,
GC, OS reboot/power loss and Native qualification remain open under AWAI-173
and the linked issues. This is not full WNFS certification.

The live owner-store/AwaiVol format has not changed. The new API is not yet
its default read/write path. Copy migration, real-user unlock and live cutover
remain AWAI-2798/2799 work; existing data and keys must be preserved.

## Verification

```
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
pnpm run hygiene
pnpm run test:scripts
pnpm run osdk:check
```

The CI workflow additionally stages the exact canonical envelope source and
runs `test/custody-check.cljc` with the owning source's library classpath.
The integration test generates a synthetic identity, seals it with the existing
keystore, passes an ephemeral unlock through fd3 to a fresh process, and
recovers 262121 bytes from ciphertext CAR after deleting its own loose cache.
Wrong unlock and modified CAR produce no successful output. No real owner keys,
live mounts or user files are used. Fixture directories are kept under the
task's `.agent-output`; the unlock is never saved or logged.

Local dated Rust measurements verify both directions: CLJC reads an upstream
private tree and upstream reads a CLJC private tree. Frozen source generators,
versions and receipts are in `test/corpus`. CI replays the frozen corpus without
running Rust. Process recovery is distinct from OS reboot, physical power loss
and independent-node durability.

## License

Apache License 2.0; see [LICENSE](LICENSE). Dependencies keep their own licenses.
