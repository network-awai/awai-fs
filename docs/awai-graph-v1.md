# awai-graph-v1

An encrypted, versioned file store for one owner's own storage (AWAI-4398). WNFS stays the format for sharing and
export; nothing converts between the two silently. Owner decisions of 2026-12-10: a new format, keyed hashes instead
of RSA labels, deduplication with the owner's key on the owner's own storage only.

Status: implemented in `.cljc` under `src/awai/graph/` and in Kotoba under `native/`, not used by any product. Not independently reviewed.

Symlink-bearing commits use version 2 instead. See [awai-graph-v2.md](awai-graph-v2.md). A commit with no symlinks remains byte-identical version 1, so older programs keep reading symlink-free drives with `olderProgramsRead: yes` for v1.

## Objects

Everything is an encrypted object of at most 262,144 bytes, stored under its CIDv1 (raw, SHA-256 of the ciphertext).
The root secret is 32 random bytes, kept by the existing custody layer.

```
sub(kind) = HMAC-SHA-256(root secret, "awai-graph-v1/" || kind)         kind: chunk | list | node | commit | tags
key       = HMAC-SHA-256(sub(kind), payload)
object    = AES-256-GCM(key, nonce = 12 zero bytes, aad = "awai-graph-v1/" || kind, payload) || 16-byte tag
ref       = SHA-256(object) || key                                       64 bytes
```

A ref is the only way to read an object, and refs are stored only inside other encrypted objects.

| kind | payload |
|---|---|
| chunk | one byte, 0 (raw) or 1 (Zstandard), then up to 262,104 bytes of file data before compression |
| list | chunk refs, concatenated; at most 4,000 |
| node | DAG-CBOR `[0, [[path, size, mtime, mode, content], …]]` (leaf) or `[1, [[first path, ref], …]]` |
| commit | DAG-CBOR `[1, sequence, time, root ref or null, parent ref or null, file count, tags ref or null]` |
| tags | DAG-CBOR `[previous tags ref or null, [[path, tag or null, 1 or 0], …]]` |

`content` is file bytes (512 or fewer), or `[0, refs]` for up to 8 chunks, or `[1, refs]` for lists of chunks.

**Compression.** A chunk is compressed (the `.cljc` writer uses level 3) only if that saves at least 1/16. The key is derived from the bytes
that are encrypted, after compression. Deriving it from the file data would be unsafe: two Zstandard versions could
produce different bytes under one key and nonce.

**Tree.** A B+ tree ordered by path (UTF-16 code units), at most 64 items a node. An edit rewrites only the nodes from
the changed leaves to the root. Equal contents reached by different edits may have different roots.

**Tags.** A commit names the newest entry of an append-only log of tag changes: 1 adds a tag to a path, 0 removes it,
and a null tag removes all of them. Removing a file adds that last kind. A tag is 1–128 characters, in NFC, without
control characters. Searches use a SQLite index built from the log. It can be rebuilt at any time, is not part of the
stored data, and **holds paths and tags unencrypted**, so it lives in memory unless the caller names a file.

By convention a tag `link:PATH` on a file is a link from it to PATH; the native program's `links` follows them. To
anything else it is a tag like any other, so the path is at most 123 characters. Removing a file removes the links from
it, not those to it.

**Paths.** Segments joined by `/`. Empty, `.`, `..` and NUL are refused, as are unpaired surrogates, more than 1,024
characters, and a file that is also a directory. Only regular files are stored.

**Heads.** `head-NNNNNNNN` holds the ref of one commit, encrypted with AES-256-GCM under `sub("head")` and a random
nonce, with the name as associated data. Heads are never replaced: two writers of the same sequence conflict, and the
second is refused. A commit is saved only when its head is durable, and its blocks are made durable first.

**Why a 12-byte nonce is safe here.** The WNFS profile refuses 12-byte nonces because it picks them at random under a
shared key. Here each key encrypts exactly one payload, so the nonce carries no information.

**Reclaiming space.** `copy-live!` copies the newest commits and what they use into a new, empty store, which leaves
out unreferenced objects and merges small packs. It never deletes; removing the old store is the owner's step.

## Threats

The storage provider sees objects and may read, change, drop or replay them. The root secret, the owner's machine and
writers holding the secret are trusted.

| Threat | Result |
|---|---|
| Reads stored data | Sees object sizes, counts, times, and head numbers. Not names, contents, tree shape or tags. |
| Learns that data repeats | **Accepted.** The same data is stored once, so equal uploads are visible as "already there". |
| Guesses a file and checks | Prevented: keys need the owner's secret, so a guess cannot be turned into a CID. |
| Infers content from size | **Accepted.** Compressed sizes say something about content. Do not let an attacker mix their data into a secret file and watch its size. |
| Changes or swaps an object | Refused: CID, then authentication, then kind. |
| Drops an object | Refused when read. |
| Replays an old head, or drops the newest | Detected only if the caller passes the last sequence it saw (`:min-sequence`). Otherwise the older state looks current. |
| Huge or hostile objects | Bounded: object size, decompressed size, tree depth, strict ordering and key ranges. |
| Reads a search index file | Sees every path and tag. Keep it on the owner's own disk, or in memory. |
| Loses the root secret | Everything is lost. Backup is the custody layer's job. |
| Root secret leaks | Everything, past and future, is readable. There is no rotation: move to a new store. |
| A ref leaks | That object and everything under it is readable. It cannot be revoked. |
| Crash or power loss | A saved head stays readable. An unsaved commit leaves unreferenced objects. |

AES-GCM is not key-committing. That does not matter here: a reader takes the key and the object's hash from the same
authenticated parent.

A drive can also be kept in one file with no file system: `docs/awai-disk-1.md`.

## Not covered

Sharing with other people, reclaiming space in place, symbolic links, extended attributes, and an independent security
review.
