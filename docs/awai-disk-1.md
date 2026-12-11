# awai-disk-1

An `awai-graph-v1` drive in one file of fixed size, with no file system inside it (AWAI-4414, space reuse in AWAI-4421). Status: native only,
tried on files only, with made-up data. **It does not open real disks.** Not
independently reviewed.

```
awaifs format FILE MEBIBYTES          makes a new file; never overwrites one
awaifs save-dir FILE KEY DIR TIME     and the other commands, with FILE in place of the drive's directory
awaifs compact FILE KEY [KEEP]        reclaim space from expired commits and dead blocks (see native/DISK-RECLAIM.md)
```

## Layout

Units of 4,096 bytes; numbers are 64-bit, little-endian. The last 32 of a unit's first 256 bytes are the SHA-256 of the
other 224.

| Unit | Contents |
|---|---|
| 0, and the last | label: `AWAIDSK1`, version 1, size, 4096, then at 32 a random id of 16 bytes. The last serves if the first is damaged |
| 1, 2 | marks, used in turn: `AWAIMRK1`, how far the log goes, the id at 32 |
| 3, 4 | transient compaction journal (`AWAIGC01`) during space reuse only; all zeros at rest (`native/DISK-RECLAIM.md`) |
| from 8 | the log |

The log is records, each at the start of a unit: `AWAIREC1`, kind, n, its own place, the id at 32, and at 48 the last 32
bytes of the record before (of the label, for the first).

| kind | n | |
|---|---|---|
| 1, a pack | length | the pack, a CARv1 file, starts in the next unit |
| 2, a head | sequence | the 92 bytes of the head file, at 96 |

## Saving

1. The pack's bytes are written after the end of the log, and synced (`F_FULLFSYNC`).
2. The pack's record and the head's are written, and synced. Now it is saved.
3. A mark is written. It need not last yet.

So a save of up to 64 MiB takes two syncs. A save that did not finish leaves something after the end of the log, or a
pack no head names. The log ends at the first unit that is not its next record. If that is before the mark, something
saved is damaged: saving and listing are refused, and `restore` and `verify` go on past it and say so.

One writer at a time (`flock`); readers need no lock. A save that does not fit is refused and changes nothing that was
saved.

## Threats

As for `awai-graph-v1`, and: the label, the records and their times of writing are not encrypted or authenticated, only
checked for accidents. Whoever can write the file can drop the newest commits; pass `AWAI_MIN_SEQUENCE` to notice. A
newest head damaged after its mark was lost too looks like a save that did not finish.
