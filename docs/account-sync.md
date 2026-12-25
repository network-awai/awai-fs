# Sync of the storage host with Yataverse

A copy of everything the apps keep in the storage host, on a server that cannot
read it, so that a lost device is not a lost note (AWAI-4117). The code is
`rust/sync` (`awai-volume-sync`). The Drive app runs it. The server's half is
`docs/volume-commits.md` in `network-awai/app-itonami-yataverse`.

## Two keys

| Key | Opens | Who has it |
| --- | --- | --- |
| Account key | The list of the apps and the packs; signs the commits | The person, and Drive on each signed-in device |
| Recovery key of an app | The app's file | The person, and that app on each device |

A new device needs both. With the account key alone the encrypted blocks come
back, but no content can be read. Neither key is ever sent.

The account key stands in for the Awai passkey account, which cannot sign these
commits yet. It is one random key, shown as text like a recovery key. Changing
to another account on a device, replacing a key that somebody else has seen, and
deleting what was sent do not exist yet.

## What the server sees

- One volume per account, named by the digest of its public key.
- Sealed packs with random-looking names: how many, how large, and when.
- A numbered chain of signed commits, and the address each request comes from.

It does not see app names, the number of files, a file name, or a key. The list
of apps is in the sealed part of the manifest.

## One run

1. Read the newest commit, and check that it continues what this device has
   seen before (`rolled-back`, `history-split`).
2. For each app, compare the server's version, this device's version, and the
   last version both had.

| This device | Server | Result |
| --- | --- | --- |
| has nothing | has a version | it is brought back, whole or not at all |
| changed | unchanged | sent |
| unchanged | changed | `newer`: nothing is sent; the person may load it |
| changed | changed | `conflict`: nothing is sent; the person may load it |

3. Send the new blocks as packs, then the manifest, then one commit. The commit
   is on disk before it is sent. After a break the same commit is sent again.

Another app with a `conflict` does not stop the others. Nothing is ever merged,
and nothing on this device is replaced without a person choosing it. After a
load the app itself also asks (`Session::accept_stored`), because it remembers
that it has seen something else.

The server's zone takes ten requests in ten seconds from one address. When it
refuses more (429), the run waits and goes on.

`Net::allowed` is asked before every request. Without consent there is none,
and taking the consent back stops a run that is going on. `Granted` puts one
approval with a limit on requests, bytes and time in front of a connection
(`rust/sync/src/grant.rs`, `docs/decisions/awai-4129-batch-consent.md`).

## Limits

- A break after some packs have been sent leaves them on the server unused. The
  server has no way to delete yet, so they stay. They do not count for the limit.
- A pack is dropped from the list when none of its blocks is in use, and all are
  written again when less than half of their bytes is.
- What is sent in one run is held in memory at once.
- A new device has nothing to compare with, so it accepts the version the
  server shows first.

## Decisions

Inputs: `docs/decisions/awai-4117-sync.mts`, evaluated with
`design-default@2026-12-18.2`. The agent that wrote the code gave the scores.

| Decision | Chosen | Others |
| --- | --- | --- |
| Key of the account | own account key 126 | derived from a recovery key 88, ATProto token 84, wait for the passkey account 93 |
| Commit chains | one per account 129 | one per app 99 |

## Two devices at the same moment

[Measured over the live server](evidence/awai-4133-two-devices-20261225/README.md) on 2026-12-25: 8 rounds, one first in each, nothing overwritten.
