## ELI5
<!-- 2-3 plain-language sentences explaining what changes, why it matters, and what is affected. -->

## Problem & Linked Issue
- Problem:
- Linear Issue: `AWAI-XXXX` (parent: `AWAI-XXXX`)
- Bot Item: `#XXXX`

## Before / After
- Before:
- After:

## DesignDecision & OSDK Receipt
- `decisionId` / `inputsDigest` / selected option (if applicable):
- `VALIDATE_ONLY` -> `VALIDATE_AND_EXECUTE` receipt digest (if applicable):
- `dataEqualsAuthority: false` / `proposalOnly: true` / `grantsAuthority: false`

## Testing & Golden Journey
- Static ratchets (`pnpm run ratchets:check && pnpm run ratchets:test`):
- Performance contract (`pnpm run perf:check && pnpm run perf:test`):
- Repo check suite (`pnpm run check`):
- Awai VM CI (`awai-vm/host`, `awai-vm/rust`):
- Zero macOS GUI / Keychain / TCC verification used.
- Unmeasured scope (explicitly `unmeasured`; never coerce to `0` or `pass`):

## Performance Contract
- N=20 / 10N=200 block-read & mount counts (lazy mount pack reads, O(1) indexed lookup reads/bytes, full-volume scans, SHA-256 verification):
- Unmeasured items (explicitly `unmeasured`; never coerce to `0` or `pass`):

## Risk & Rollback
- Expected failure modes and residual risks:
- Rollback plan (1 command or revert target PR):
- `requiresOwner`: `false` / `true` (reason)

## Handan Scope
- Linear: `AWAI-XXXX`
- Scope: `codex:AWAI-XXXX`
- Bot Item: `#XXXX`
