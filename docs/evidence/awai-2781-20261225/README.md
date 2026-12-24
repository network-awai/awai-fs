# Saving, stopping and damaging the storage host (AWAI-2781)

`scripts/qa-bundle.mts` starts the real host process, saves a computed corpus (five files, 99 blocks and a root), and then stops, empties and damages the storage. It uses real flushes and no person's data. Run it again with:

```
node scripts/qa-bundle.mts --out DIR
```

| Check | [Mac, APFS](mac.json) | [Linux container without a network, ext4](linux-container.json) |
|---|---|---|
| All processes killed, cache deleted: the root CID gives back the same bytes, sizes, SHA-256 and CIDs | pass | pass |
| 100,100 bytes out of one file, read from 3 of its 81 blocks | pass | pass |
| Killed 20 times while writing | 53 confirmed blocks kept, 0 wrong | 31 confirmed blocks kept, 0 wrong |
| Root records damaged, or gone | the host does not start | the host does not start |
| Root of an unknown format version | stopped, no read, no write | stopped, no read, no write |
| One bit of the root block changed | stopped, no read, no write | stopped, no read, no write |
| Data files gone | no read, no write | no read, no write |
| A link to a block that nobody saved | refused | refused |
| Control: the damage undone | everything readable | everything readable |

In no case did the host answer with older or other content. The corpus root is the same on both machines.

**Found by this bundle:** before commit `5dfee87`, both hosts opened a volume whose root record named an unknown format, and wrote to it. Both now stop, and a test in each host fails without the fix.

## Not tested

Each of these is a different loss, and the results above say nothing about them. The JSON files list them as `not-run`.

- A restart of the operating system, which loses its cache.
- A real power cut. The raw disk format has a simulation (`native/disk_test.py`); this host has none.
- The loss of an independent machine. The host keeps one copy.

## What may be said

| May be said | Only with this limit |
|---|---|
| What the host confirmed is still there after its process is killed | tested by killing the process, on APFS and ext4 |
| Damaged storage is refused, not replaced by an older version | for the kinds of damage in the table |
| The same content has the same address on a Mac and on Linux | for the files of the corpus |

**Not to be said:** safe against a power cut, copies on independent machines, results of customers, speed, or production use.
