# Reusing Freed Space on `awai-disk-1` (AWAI-4421)

This document specifies how `awai-disk-1` reclaims and reuses space freed by overwritten, deleted, or expired commits in steady use without unbounded disk growth, while remaining power-loss-safe at every write and keeping `olderProgramsRead === "yes"` (`osdk/decision.mts`).

## (a) Which commits are kept and how data becomes reclaimable

Every `save` or `save-dir` appends a new commit `sequence = prev + 1` and its `head` record (`kind = 2`) to the log. Unreferenced blocks arise from:

1. **Expired commits**: commits older than the retention window.
2. **Overwritten or deleted files**: file chunks, chunk lists (`K-LIST`), and B+ tree nodes (`K-NODE`) that are no longer referenced by any kept commit.
3. **Unfinished or failed saves**: bytes written past `V-END` (or an orphaned `kind = 1` pack whose `kind = 2` head was never written before a crash or full-disk failure).

### Retention policy

- **Kept commits**: the newest `K` commits present on the disk (`K >= 1`), selected by highest `sequence` number in ascending order.
- **Explicit compaction**: `awaifs compact DISK KEY [KEEP]`. `KEEP` defaults to `AWAI_KEEP` if set, otherwise `1`.
- **Automatic space reuse during `save` / `save-dir`**: enabled by default on `awai-disk-1` drives (opt out with `AWAI_NO_AUTO_COMPACT=1`), keeping `K = max(1, AWAI_KEEP)` (default `1`) newest commits before the new save is written.
  - Normal saves while plenty of space remains (`2 * used + est_bytes <= usable` and `V-END + est_bytes <= size - 2 * UNIT`) perform **zero** compaction work and preserve all prior commits.
  - When a save either will not fit in the remaining tail (`V-END + est_bytes > size - 2 * UNIT`) or crosses the headroom watermark (`2 * used + est_bytes > usable`) with worthwhile dead space in the compactable suffix (`>= 256 KiB` and `>= 25%` of the suffix, or needed to fit `est_bytes`), compaction runs automatically before sealing and writing the new commit.

### Live-object reachability (mark phase)

For each kept commit `c` (decrypted from its kept `head` record):

1. Mark the `K-COMMIT` object `c.ref`.
2. Walk the entire `K-TAGS` log chain `c.tags -> prev -> ... -> null`, marking every reachable `K-TAGS` object (stopping early if already marked).
3. Recursively walk the B+ tree from `c.root` (skipping already-marked `K-NODE` objects):
   - Internal nodes: mark and recurse on every child `K-NODE` ref.
   - Leaf nodes: inline entries (<= 512 bytes) live inside the leaf node; direct chunk lists (`[0, refs]`) mark every `K-CHUNK` ref; indirect chunk lists (`[1, refs]`) mark every `K-LIST` ref, fetch and authenticate the `K-LIST` object, and mark every `K-CHUNK` ref inside it.

Compaction **never** decrypts or recompresses `K-CHUNK` payloads: live objects are copied as raw ciphertext bytes from their verified pack offsets, verifying `SHA-256(ciphertext) == hash` for every copied object. If any live object or metadata object fails verification, compaction aborts fail-closed before altering any committed disk region or label.

## (b) How live data is moved and compacted

An `awai-disk-1` file of fixed size `S` consists of 4,096-byte (`UNIT`) units:

| Unit | Contents |
|---|---|
| `0`, and `N - 1` (`S - UNIT`) | Double labels (`AWAIDSK1`, v1, `size`, `4096`, 16-byte `DID` at offset 32, SHA-256 of `[0..224)` at `[224..256)`) |
| `1`, `2` | Double marks (`AWAIMRK1`, log end offset `end` at offset 8, `DID` at offset 32, SHA-256 at `[224..256)`) |
| `3`, `4` | Transient Compaction Journal (`AWAIGC01` during compaction only; **all zeros at rest**) |
| `5..7` | Unused (zeros) |
| `8 .. N - 2` (`DISK-START = 32768 .. S - UNIT`) | Linear log of `AWAIREC1` records (`kind = 1` CARv1 packs, `kind = 2` heads) |

### Prefix preservation + two crash-safe staging modes

Let the current log occupy `[DISK-START, E0)` with usable tail `F = (S - UNIT) - E0`. Compaction selects a cut point `P_keep` (a record boundary in `[DISK-START, E0)` with no unkept `kind = 2` head before `P_keep`) and rewrites only the suffix `[P_keep, E0)` into a smaller compacted suffix `[P_keep, target_end)` of aligned length `L_suf = target_end - P_keep`:

- **Full compaction (`P_keep = DISK-START`)**: allocates a fresh random 16-byte `new_did != old_did`, packs all live objects into CARv1 pack(s) (<= 64 MiB each) followed by all kept heads, and switches both labels and marks to `new_did`.
- **Prefix-preserving suffix compaction (`P_keep > DISK-START`)**: preserves leading high-density cold `kind = 1` packs (and any kept heads before `P_keep`) untouched in `[DISK-START, P_keep)` with `new_did = old_did`, compacting only the suffix `[P_keep, E0)`. This avoids rewriting cold data during auto-compaction and allows steady-state space reuse even when live data exceeds 50% of disk capacity (e.g., 40 MiB cold data + 5 MiB hot churn on a 64 MiB disk).
- Explicit `awaifs compact` prefers `P_keep = DISK-START` (maximum reclamation) and falls back to `P_keep > DISK-START` only if full compaction does not fit; automatic compaction skips leading `>= 90%`-live packs first unless full compaction is needed to fit the incoming save.

Given `(P_keep, L_suf)` with `target_end = P_keep + L_suf`, compaction picks the first mode that fits in the free tail `[max(E0, target_end), S - UNIT)`:

1. **Mode 1 — Whole-Stage (`max(E0, target_end) + L_suf <= S - UNIT`)**:
   The entire compacted suffix (`L_suf` bytes, with `AWAIREC1` headers already stamped for destination `[P_keep, target_end)`) is written contiguously to `[stage_at, stage_at + L_suf)` in the free tail, hashed (`stage_sha256`), synced, journaled in Units 3 & 4, and then copied down to `[P_keep, target_end)`.
2. **Mode 2 — Evacuation + Untouched Source Packs (`max(E0, target_end) + round_up(evac_len) + round_up(manifest_len) <= S - UNIT`)**:
   Used when `L_suf` exceeds the remaining tail (for example, full 30 MiB overwrites on a 64 MiB disk where `E0 = 60 MiB`, `L_suf = 30 MiB`, `F = 4 MiB`).
   - Any live object whose current pack starts at `< target_end` (and `>= P_keep`) is copied into a single CARv1 **Evacuation Pack** at `evac_at = max(E0, target_end)`.
   - Every existing pack starting at `>= target_end` is **100% disjoint** from `[P_keep, target_end)` and stays untouched in place.
   - A **Recovery Manifest** (`AWAIMNF1`) listing `(evac_at, evac_len, evac_sha256)`, all untouched source pack `(data_off, data_len)` pairs, and all kept `(sequence, sealed_head)` entries is written right after the Evacuation Pack and hashed (`stage_sha256`).
   - Because `AWAIREC1` headers depend only on pack byte lengths and head records, `target_chain` (the SHA-256 of the final record at `target_end - UNIT`) is computed deterministically before writing the journal.
   - Step 3 then writes the compacted suffix directly into `[P_keep, target_end)` by reading from the Evacuation Pack and untouched source packs.

If neither mode fits for any valid `P_keep` (the disk genuinely lacks free space to preserve crash-safety during compaction), compaction refuses cleanly without modifying any committed bytes.

## (c) Exact disk state and crash/power-loss recovery after every write and `fsync`

### Compaction Journal layout (`AWAIGC01`, Units 3 and 4)

All journal fields fit inside bytes `[0..224)` with `SHA-256([0..224))` stored at `[224..256)` (the first 512-byte sector):

- `0..8`: magic `AWAIGC01`
- `8..16`: version (`1`)
- `16..24`: `mode` (`1` = Whole-Stage, `2` = Evac+Source)
- `24..32`: `dest_at` (`P_keep`)
- `32..48`: `old_did` (16 bytes)
- `48..64`: `new_did` (16 bytes)
- `64..72`: `dest_len` (`L_suf`; `target_end = dest_at + dest_len`)
- `72..80`: `stage_at` (staged suffix offset in Mode 1, or Recovery Manifest offset in Mode 2; always `>= target_end`)
- `80..88`: `stage_len` (bytes hashed by `stage_sha256`)
- `88..96`: `old_end` (`E0`)
- `96..128`: `target_chain` (32-byte SHA-256 of the final `AWAIREC1` unit at `target_end - UNIT`)
- `128..160`: `stage_sha256` (32-byte SHA-256 of `[stage_at, stage_at + stage_len)`)
- `160..192`: `dest_chain_before` (32-byte `V-CHAIN` entering `dest_at`: new label SHA-256 if `dest_at == DISK-START`, else previous record's SHA-256)
- `224..256`: `unit-sum` (`SHA-256([0..224))`)

### Step-by-step write ordering and recovery invariants

Every `fsync` below is `fcntl(fd, F_FULLFSYNC)`.

| Step | Write operation | `F_FULLFSYNC` | On-disk state if power is lost / `SIGKILL` during this write (arbitrary 512-byte sector tearing) | Reader (`verify` / `restore`) recovery | Next writer (`save` / `compact`) recovery |
|---|---|---|---|---|---|
| **1** | Write staged suffix (Mode 1) or Evacuation Pack + Recovery Manifest (Mode 2) into `[max(E0, target_end), ...)` | **Sync 1** | Labels 0 & `N-1`, Marks 1 & 2, and `[DISK-START, E0)` are completely untouched; Units 3 & 4 are zeros. Any partial bytes at `>= E0` have invalid `DID`/`place`/`prev_hash` and are ignored. | Reads `old_did` log `[DISK-START, E0)` cleanly (both new and old binaries). | Reads `old_did` log cleanly and proceeds normally. |
| **2a** | Write Journal `J` to **Unit 3** | **Sync 2** | Unit 4 is zero; Unit 3 is zero, torn (bad SHA-256), or valid `J`. Both `old_did` log and synced staged/evac data are 100% intact. | If Unit 3 invalid -> reads `old_did`. If valid -> verifies `stage_sha256` and reads compacted state cleanly. | If Unit 3 valid -> rolls forward Steps 2b..5. If invalid -> proceeds on `old_did`. |
| **2b** | Write identical Journal `J` to **Unit 4** | **Sync 3** | Unit 3 is already synced & valid `J`; Unit 4 is zero/torn/valid. Both `old_did` and staged/evac data are 100% intact. | Unit 3 is valid -> reads compacted state cleanly. | Rolls forward Steps 3..5. |
| **3a** | Write compacted **pack data bytes** into `[dest_at + UNIT, ...)` (skipping `AWAIREC1` header units) | **Sync 4** | `[dest_at, target_end)` is partially overwritten. **Units 3 & 4 are both synced & valid `J`, `[DISK-START, dest_at)` is untouched, and `[stage_at, ...)` + untouched source packs (`>= target_end`) are 100% untouched & synced.** `target_chain` is NOT yet present at `target_end - UNIT`. | Sees valid `J`, sees `target_chain` not yet reached -> reads read-only directly from `[DISK-START, dest_at)` + staged image (Mode 1) or Manifest + Evac + untouched packs (Mode 2). Zero writes, zero lost commits. | Rolls forward idempotently from `[DISK-START, dest_at)` + staged image / Manifest: repeats Steps 3a -> 3b -> 4 -> 5. |
| **3b** | Write compacted `AWAIREC1` **pack and head record headers** into `[dest_at, target_end)` | **Sync 5** | All pack data bytes in `[dest_at, target_end)` are ALREADY durable from Sync 4! Either the chain at `target_end - UNIT` does not match `target_chain` yet (recovers from `J` as in Step 3a), OR the full chain matches `target_chain` (meaning every pack byte is durable!). | If `target_chain` not reached -> reads via `J` (Mode 1/2). If reached -> reads `[DISK-START, target_end)` cleanly. | If `target_chain` not reached -> repeats Steps 3a..5. If reached -> skips Step 3, finishes Steps 4..5. |
| **4a** | If `new_did != old_did`: write Label `new_did` to **Unit 0** | **Sync 6** | `[DISK-START, target_end)` is 100% durable `new_did`. Unit 0 is `old_did`, torn, or `new_did`; Unit `N-1` is `old_did`. Units 3 & 4 still hold `J`. | Reads compacted `new_did` state cleanly via `J` (or Label 0). | Finishes Steps 4a..5 (writes Label 0, Label `N-1`, Marks 1 & 2, zeros Units 3 & 4). |
| **4b** | If `new_did != old_did`: write Label `new_did` to **Unit `N-1`** | **Sync 7** | Unit 0 is synced `new_did`; Unit `N-1` is `old_did`, torn, or `new_did`. | Reads `new_did` cleanly (old binaries also read Label 0 -> `new_did`). | Finishes Steps 4b..5. |
| **4c** | Write Mark `(new_did, target_end)` to **Unit 1** (`Sync 8`), then **Unit 2** (`Sync 9`) | **Syncs 8, 9** | Both labels are `new_did` and `[DISK-START, target_end)` is durable `new_did`. Unit 1/2 transition from `old_end` to `target_end`. While Unit 3/4 hold `J`, the reader recognizes `target_chain` at `target_end` and does not treat a stale `old_end` in Unit 2 as log damage. | Reads `[DISK-START, target_end)` cleanly. | Finishes Mark 1 & Mark 2 (only if no newer valid records follow `target_end`), then Step 5. |
| **5a/5b** | Zero **Unit 3** (`Sync 10`), then zero **Unit 4** (`Sync 11`) | **Syncs 10, 11** | Labels 0 & `N-1`, Marks 1 & 2, and `[DISK-START, target_end)` are all 100% durable `new_did`. If an older binary writes new commits after `target_end` before Unit 4 is zeroed, recovery sees `target_chain` satisfied at `target_end` with a valid continuing log and only clears Unit 3/4 without touching the log. | Reads `[DISK-START, target_end)` (and any newer commits) cleanly (both new and old binaries). | Clears remaining non-zero journal unit(s) + `F_FULLFSYNC` without rewriting the log. |

### Writer locking & live reader coordination

- **Writers (`save`, `save-dir`, `compact`)**: all open the disk with `O_RDWR | O_EXLOCK | O_NONBLOCK | O_NOFOLLOW`. Two concurrent savers, two concurrent compactors, or a concurrent saver and compactor are strictly serialized by the kernel lock; the second writer exits 1 with `"cannot open the disk: is it in use?"` without writing a single byte.
- **Standalone readers (`verify`, `restore`, `list`, `cat`, `hash`, `search`, `find`, `links`, `grep`, `sql`)**: lock-free and strictly read-only. Every block is verified by `SHA-256` and `AES-256-GCM`, so a reader never returns corrupted bytes even if racing with a writer; if it sees an active journal from an interrupted compaction, it reads the consistent recovery view without modifying the disk file.
- **Resident `serve` (`holder`, `sql-session`, `read-session`)**: on `newer?` (file `mtime` change), `serve` re-checks the disk header, `DID`, journal state, and marks. If the disk was compacted (`DID` changed, journal active, or log end shrank), `serve` resets its in-memory block index and head list and re-reads the compacted log from `DISK-START` instead of incrementally tailing from the stale `V-END`.

## (d) Compatibility with older `awaifs` binaries (`olderProgramsRead`)

Evaluated against `osdk/decision.mts` and tested directly with both `origin/main` (`ef23657`, post-PR #46) and `awaifs-pr43` (`af25569`, PR #43):

- **At rest (after every completed `save`, `save-dir`, or `compact`)**:
  - Units `0` and `N - 1` are standard `AWAIDSK1` v1 labels.
  - Units `1` and `2` are standard `AWAIMRK1` marks matching the label's `DID` and exact `V-END`.
  - Units `3..7` are all zeros.
  - Units `8 .. V-END/4096 - 1` form an unbroken `AWAIREC1` chain of standard `kind = 1` CARv1 packs and `kind = 2` encrypted heads starting from `DISK-START = 32768` and chaining from the label's SHA-256.
  - Therefore, **unpatched older `awaifs` binaries (`origin/main` and `awaifs-pr43`) can `verify`, `restore`, `list`, `cat`, `hash`, `search`, `find`, `links`, `grep`, `sql`, `serve`, and even append new `save`/`save-dir` commits onto compacted disks cleanly.**
- **During an unrecovered mid-Step-3 power cut**:
  - An older binary does not know about the transient journal in Units 3 & 4; if handed an unrecovered mid-Step-3 crash image before the new binary runs recovery, the older binary fails closed (`"the disk's log is damaged"`) and never returns wrong bytes. Once the new binary opens the disk for writing (or completes compaction), Units 3 & 4 are zeroed and the disk is again 100% readable by older binaries.
- **DMN gate result (`osdk/decision.mts`)**:
  - `kind: "code-change"`, `userData: "untouched"`, `reversible: "yes"`, `tests: "pass"`, **`olderProgramsRead: "yes"`**, `worse: "no"` -> rule `basic` -> **`proceed`**.
