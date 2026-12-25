# Drive host

One process per volume owns the pack, the directory record and the control
record. Everything else, UI or OS adapter, is a client that talks to it. This
is a runnable version of the contract in app-hozon
`tauri/docs/drive-host-ipc.md`, used to test its rules with real processes and
real flushes.

It is not the product's storage format. The volume is written as
`awai.disk.otehon-host.v0`, which Awai Disk Format v2 readers refuse. No live
volume was opened or converted by this code.

## Run

```sh
node host/cli.mts create   --meta M --pack P --control C --runtime R
node host/cli.mts register --meta M --pack P --control C --runtime R \
  --product NAME --signer DIGEST --install ID --quota BYTES --credential FILE
node host/cli.mts serve    --meta M --pack P --control C --runtime R \
  --floor-meta BYTES --floor-pack BYTES --detach
node host/cli.mts status   --credential FILE --runtime R
```

`C` must be outside the volume. `FILE` holds the client's secret (mode 0600).

`rust/disk-host` is the same host for Awai OS, where the Drive app runs it in a
bound service (`docs/android-app-storage.md`). `pnpm run rust:parity` checks
that both read and write one volume; it needs `AWAI_PARITY_BIN`, the built
example `rust/app-store/examples/parity.rs`.

## Rules and the tests that hold them

| Rule | Issue | Tests |
| --- | --- | --- |
| One host per volume; a second start becomes a client | AWAI-4119 | `processes.test.mts` |
| Bytes travel as data frames; control messages have a size limit | AWAI-4120 | `processes.test.mts` |
| Both sides prove who they are; a handle alone is not enough | AWAI-4121 | both |
| One request ID has one effect, also after `SIGKILL` | AWAI-4122 | both |
| Clients cannot load a module that reaches the volume | AWAI-4123 | `processes.test.mts` |
| Failing storage is refused by probe, not by name | AWAI-4127 | `host.test.mts` |
| Eviction needs a verified second copy | AWAI-4128 | `host.test.mts` |
| Recovery, rollback and lost-device cases | AWAI-4134 to 4137 | `host.test.mts` |
| Space is reserved before bytes are taken | AWAI-4138 | `host.test.mts` |
| Volume and control record are excluded from OS backup | AWAI-4139 | `host.test.mts` |
| A commit on an old base is not sent; an older or split history stops sync | AWAI-4130 | `commit-chain.test.mts` |
| A portable keyslot with a weak derivation, another format or a changed header is refused; an older writer only reads | AWAI-4124, 4137 | `portable-slot.test.mts` |

`pnpm run host:check` runs the type check and the test files. It needs
`pnpm --dir osdk install --frozen-lockfile` for TypeScript.

## Syncing with the gateway

`commit-chain.mts` is the client side of the gateway's volume commits. It
remembers the newest commit this device has seen and refuses a server that
shows an older history or another one. The memory is one file on the device:

- A new device, or one whose file was deleted, has nothing to compare with. It
  accepts what the server shows and reports `trust: "first-use"`. Do not tell
  the person that a rollback was checked in that case.
- If the whole device is put back to an older state, the memory goes back too,
  and nothing here notices.
- Two devices do not compare what they have seen with each other.

`refusalText` gives the sentence to show for each refusal. The gateway route is off.

## What is missing

- The full set has run on macOS only. CI runs Linux in a container whose only disk is tmpfs. The host
  refuses to write there, so three process tests are skipped, among them the one for `SIGKILL`. Set
  `AWAI_HOST_TEST_DIR` to a directory on ext4 to run them. Windows has not been run; the
  Windows exclusions are tested only against a recorded command runner.
- Node cannot read the peer's OS credentials from a socket, so identity rests
  on the registered secret and the host's key, not on the signing identity that
  the OS reports.
- The control record is protected by file mode and a MAC, not encrypted.
- `SIGKILL` tests a process death. A power cut on a real device is not tested.
- The Portable container does not exist, so its format is refused. `portable-slot.mts` has only the
  part that needs no key: the bytes a keyslot authenticates, with a golden corpus in
  `fixtures/portable-slot.v3-draft.json`, what a reader refuses, and the check of the signed list of
  blocks. Encryption, key derivation and the MAC of the lease are not written. The format name and the
  floor for Argon2id (64 MiB, 3 passes, 4 lanes; `docs/decisions/awai-4124-portable-kdf.mts`) are drafts until
  someone from outside has reviewed the cryptography. How a passkey opens a slot is not decided, so
  such a slot is refused.

## Changing the key of a namespace (AWAI-4126)

A namespace belongs to the key that signs its closures. Another key takes over
with the first closure it signs: that closure carries a change which the old and
the new key have both signed. The rule is in `signer-change.mts`; the Rust host
(`rust/disk-host/src/signer.rs`) reads the same test vectors.

- One missing signature, another app, another closure, a change that was used
  before and an epoch that is not newer are refused. Nothing is written then.
- Closure and key change in one commit. A crash leaves the old key with the old
  closure, or the new key with the new one.
- From then on the old key is refused, also after the app is registered again.

Limits: whoever holds the old key can make this change, so it helps against a
key that was seen only if it is changed first. Old content that somebody copied
stays readable with the old key. A device that has missed a change takes the new
content only from the closure that carries it; after later saves it has to start
from an empty namespace. No app changes its key yet: sealing the content again
under a new recovery key is the app store's part.
