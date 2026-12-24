# An app's data in Awai FS on Awai OS

How one app keeps its file in the storage host, and gets it back on another
device. The code is in `rust/`. Memo is the first app (AWAI-4117).

## Parts

| Part | Crate | Runs in |
| --- | --- | --- |
| `awai-disk-host` | `rust/disk-host` | the Drive app, in one bound service process |
| `awai-app-store` | `rust/app-store` | the app that owns the data |
| `awai-volume-sync` | `rust/sync` | the Drive app, outside the service process |

The host stores blocks and one signed closure (epoch, root, content list) per
app. It sees ciphertext only. The app seals its file with `awai-graph-v1`
under keys derived from its recovery key, so the host cannot read it.

`rust/disk-host` writes the same volume as `host/volume.mts`
(`awai.disk.otehon-host.v0`). `host/rust-parity.test.mts` opens a Rust volume
with the `.mts` host and the reverse, and reads the app's file with the `.cljc`
graph reader.

## What is refused

| Case | Who refuses | Code for the app |
| --- | --- | --- |
| A block outside the caller's own namespace | host | `unauthorized` |
| A save on an old base | host | `base-epoch-stale` |
| More bytes than the app's quota | host | `quota-exceeded` |
| A volume older than the control record remembers | host | `storage-stopped` |
| Data older than the app itself has seen | app | `rolled-back` |
| Data that does not continue what the app has seen | app | `history-split` |
| A changed block | host and app | `content-changed`, `backup-changed` |
| A wrong recovery key | app | `wrong-key` |

The caller never states its own name. The transport takes it from the operating
system and passes it to `ipc::handle`. Every code that reaches a person has one
Japanese and one English sentence (`Error::text`).

## When the storage comes, goes or was replaced

`Session` (`rust/app-store/src/session.rs`) decides which copy an app uses.

- No storage, or none reached yet: the app keeps its own file, as before.
- The first save that reaches the storage creates the recovery key and moves the
  content. The app's own file stays where it is and is not read again.
- From then on a missing or silent storage is an error. The app does not fall
  back to the old file, because two diverging copies would lose something.
- A reinstalled app asks for the recovery key. Without the key the person can go
  on with a file of the app's own; the storage stays untouched.
- When the storage was emptied, saving stops until a backup is restored. A
  backup older than what the device has seen needs an extra confirmation.

## Limits

- The app's memory of the newest epoch is one file on the device. A new device
  has nothing to compare with, so it cannot tell an old backup from a new one.
- The app compares the newest epoch and its root only. Another history that has
  grown past the epoch this device saw is taken for a newer one.
- If the whole device is put back to an older state, nothing here notices.
- The recovery key is the only way back. Without it a backup cannot be opened.
- The client identity has no install ID, unlike `drive-host-ipc.md` §6.1, so a
  reinstalled app can open its old data with the recovery key.
- A backup is a file the person moves. The copy on a server is a separate part:
  [account-sync.md](account-sync.md).

## Decisions

Inputs: `docs/decisions/awai-4119-app-storage.mts`. Evaluated with
`design-default@2026-12-18.2`; all three are decided by the agent.

| Decision | Chosen | Others |
| --- | --- | --- |
| First app | Memo 134 | Yotei 118, Renrakusaki 102 |
| Host on Android | Rust core in the Drive app's service 123 | Java in the same service 101, a library in each app 86 |
| Sealing | `awai-graph-v1` 131 | WNFS 96, a new format 93 |
