# awai-graph-v2

`awai-graph-v2` extends [awai-graph-v1](awai-graph-v1.md) with symbolic links and typed whiteouts. It is emitted only when a commit tree contains at least one symlink or whiteout. A commit with zero symlinks and zero whiteouts keeps the exact version 1 encoding, so `olderProgramsRead: yes` remains true for symlink-free and whiteout-free drives and `native/compare.cljs` compatibility checks keep passing byte-for-byte.

## Commit version

The commit payload keeps the v1 shape with `version` set to `2` when the resulting tree contains a symlink or a whiteout and `1` otherwise. Readers that only understand v1 reject version `2` with `invalid-commit` instead of interpreting symlink or whiteout entries as regular files. Readers that support v2 accept both versions transparently. In particular, a v1-only validator refuses a version 2 commit that carries whiteouts.

## Leaf entries

In v2, a leaf entry is `[path, size, mtime, mode, content, kind]`.

| kind | meaning | content | size |
| --- | --- | --- | --- |
| `0` | regular file | the v1 content value | file byte length |
| `1` | symlink | the target as a UTF-8 string | byte length of the target |
| `2` | typed whiteout | empty byte string (native tag 4 with empty byte string payload) | `0` |

A whiteout records that the path was deleted from a lower layer. It never collides with a regular filename such as `.awai-whiteout`, because the deletion is the typed `kind = 2` leaf entry itself, not an extra file. Readers hide whiteout paths entirely. They return no entry from directory listing, lookup, `cat`, `find`, `grep`, search, or restore, and they never materialise a ghost file on restore.

Symlink targets must be non-empty, at most 1,024 bytes when encoded as UTF-8, and contain no NUL byte. The mount daemon never follows a stored symlink to a host path. It returns the raw target string to the NFS client. When the mount policy option `allowOutsideSymlink` is false, a target that resolves outside the mount root is refused at creation time.

In v1 format, leaf entries keep the five element shape `[path, size, mtime, mode, content]` and have no `kind` field.

## Failure modes

* Version `2` seen by a v1-only validator is refused as `invalid-commit`.
* A v2 entry with an unknown kind, an empty target, a target longer than 1,024 bytes, or a NUL byte is refused as `invalid-entry` or `invalid-symlink-target`.
* A symlink entry carrying chunk references is refused. Symlink targets are stored inline in the leaf entry.
* A whiteout entry with non-zero size or non-empty content is refused as `invalid-entry`.
* The native `awaifs save` operations accept `W<path>` for a typed whiteout and `R<path>` for a plain removal. The mount router emits `W` for Tier A deletions so the deletion is recorded as a whiteout leaf instead of silently dropping the path.
