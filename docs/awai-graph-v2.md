# awai-graph-v2

`awai-graph-v2` extends [awai-graph-v1](awai-graph-v1.md) with symbolic links. It is emitted only when a commit tree contains at least one symlink. A commit with zero symlinks keeps the exact version 1 encoding, so `olderProgramsRead: yes` remains true for symlink-free drives and `native/compare.cljs` compatibility checks keep passing byte-for-byte.

## Commit version

The commit payload keeps the v1 shape with `version` set to `2` when the resulting tree contains a symlink and `1` otherwise. Readers that only understand v1 reject version `2` with `invalid-commit` instead of interpreting symlink entries as regular files. Readers that support v2 accept both versions transparently.

## Leaf entries

In v2, a leaf entry is `[path, size, mtime, mode, content, kind]`.

| kind | meaning | content | size |
| --- | --- | --- | --- |
| `0` | regular file | the v1 content value | file byte length |
| `1` | symlink | the target as a UTF-8 string | byte length of the target |

Symlink targets must be non-empty, at most 1,024 bytes when encoded as UTF-8, and contain no NUL byte. The mount daemon never follows a stored symlink to a host path. It returns the raw target string to the NFS client. When the mount policy option `allowOutsideSymlink` is false, a target that resolves outside the mount root is refused at creation time.

In v1 format, leaf entries keep the five element shape `[path, size, mtime, mode, content]` and have no `kind` field.

## Failure modes

* Version `2` seen by a v1-only validator is refused as `invalid-commit`.
* A v2 entry with an unknown kind, an empty target, a target longer than 1,024 bytes, or a NUL byte is refused as `invalid-entry` or `invalid-symlink-target`.
* A symlink entry carrying chunk references is refused. Symlink targets are stored inline in the leaf entry.
