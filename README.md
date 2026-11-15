# WNFS in CLJC — Otehon implementation, in progress

Owner direction (2026-11-16): implement WNFS in `.cljc`; upstream Rust is
an interoperability oracle, not the product runtime. This supersedes the
reference-only direction in `../owner-store/AWAI-173-private-sharing-design.md`.
The live owner-store/AwaiVol format has **not** changed.

The normative target is `wnfs-wg/spec` revision
`5229f36dc023904bb5c71eea3cc56b4fd5fbbe13` (latest main checked 2026-11-16).
See `source-lock.json`. Upstream `wnfs 0.3.0` emits node version `1.0.0`,
where this specification describes `0.2.0`. Never change the target version to
match the oracle silently, or claim full interoperability from primitive tests.

Implemented in this first unit:

- Portable CLJC bounds, snapshot-key derivation contract and external-block
  framing: random 24-byte nonce, XChaCha20-Poly1305, 16-byte tag, maximum
  plaintext 262104 bytes. Noble provides cryptographic primitives on Otehon.
- CLJC degree-16 HAMT construction/lookup with three-entry buckets, binary
  CID ordering, unique multivalues and bounded full-hash collision refusal.
  Labels are supplied RSA accumulators; constructing/proving them is pending.
  Serialized forest import/export verifies root version, shape, bitmap count,
  bucket order, route prefixes, duplicate labels/children, and CID digests.
  A dated upstream HAMT corpus with 79 labels matches every node byte and CID.
- Otehon CIDv1 immutable loose-block I/O with digest verification, fsync and
  no-clobber publication. This bounded profile admits raw/DAG-CBOR blocks and
  BLAKE3-256/SHA-256; unknown codecs/hashes are refused. Physical Pack/CAR
  placement is not connected yet.
- Canonical DAG-CBOR via the pinned IPLD codec. This reuses the canonical codec
  instead of inventing an EDN representation of WNFS bytes.

`private-wnfs.md` section 3.1.4.1 contradicts itself: its diagram and the
40-byte overhead specify a **24-byte** IV, while a later sentence says 12.
This implementation uses the XChaCha20-Poly1305 24-byte nonce and refuses 12.
This interpretation is explicit; the contradictory text remains an upstream gap.

Not implemented/qualified: PrivateNode header
and file/directory codec, RSA name accumulation/proofs, skip ratchet, AES-KWP,
sharing/rotation, owner-key custody, Pack/CAR integration, trusted root publication,
copy migration, multi-device recovery, Native/JVM provider, independent-node
retention and production. CLJC source alone does not qualify those paths.
`model/seal-external` is a deterministic primitive for corpus use; product calls
must use fresh keys per content change and `otehon/seal-block` random nonces.
The loose block API must only receive ciphertext or encrypted forest structure;
it cannot decide whether arbitrary supplied raw bytes are plaintext.

## Verification

```
cd otehon/wnfs-cljc
npm ci --ignore-scripts
npm test
```

All fixtures are synthetic. `test/corpus/external-rust.json` was measured locally
on 2026-11-16 with Rust 1.99.1, blake3 and chacha20poly1305 0.10.1. It checks
independent primitive bytes in both directions, not full WNFS interoperability.
The generator and exact versions are recorded beside the fixture. Rust is not a
build, test, packaging or runtime dependency of this CLJC implementation.
A fresh nbb process reopens a ciphertext forest, decrypts two external blocks
(including a maximum-sized block), and matches the full plaintext SHA-256;
missing/corrupt blocks fail. This is local process recovery, not remote backend
rehydration, OS reboot, power-loss or independent-node durability.
Tests keep disposable block directories under this worktree's `.agent-output`.
No live volume, real keys, remote backend or user files are accessed.
