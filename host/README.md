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

`pnpm run host:check` runs the type check and both test files. It needs
`pnpm --dir osdk install --frozen-lockfile` for TypeScript.

## What is missing

- Only macOS has been run. Linux, Windows and Android have not. The Windows exclusions are tested only
  against a recorded command runner.
- Node cannot read the peer's OS credentials from a socket, so identity rests
  on the registered secret and the host's key, not on the signing identity that
  the OS reports.
- The control record is protected by file mode and a MAC, not encrypted.
- `SIGKILL` tests a process death. A power cut on a real device is not tested.
- The Portable container does not exist, so its format is refused.
