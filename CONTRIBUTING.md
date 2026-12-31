# Contributing to `network-awai/awai-fs`

Thank you for contributing to `network-awai/awai-fs`, which owns the AwaiFS WNFS
private tree, CAR framing interface, Drive host storage service, Rust storage
crates, and Palantir OSDK mount policy. See [`README.md`](README.md) and
[`host/README.md`](host/README.md) for architecture and format details.

## 1. Issue Linkage & Pull Request Flow

- Link every pull request to a tracked Kotoba Labs Linear issue using
  `AWAI-XXXX`, `KOTOBA-XXXX`, or `JUN-XXXX` (owned orgs only: `kotoba-lang`,
  `com-junkawasaki`, `cloud-itonami`, `network-awai`; zero GFTD or mithril
  writes per `JUN-1836`).
- Fill out all 8 sections of
  [`.github/pull_request_template.md`](.github/pull_request_template.md):
  `## ELI5`, `## Problem & Linked Issue`, `## Before / After`,
  `## DesignDecision & OSDK Receipt`, `## Testing & Golden Journey`,
  `## Performance Contract`, `## Risk & Rollback`, and `## Handan Scope`.
- Keep one coherent change per pull request and rebase cleanly onto `main`.
- Preserve missing or unexecuted measurements explicitly as `unmeasured`; never
  coerce missing metrics to `0` or `pass` (`AWAI-18`).

## 2. AI-Assisted Contributions & Disclosure

- Disclose any AI or agent assistance used to draft code, specifications, tests,
  or documentation in the pull request description.
- The submitting author remains responsible for verifying every claim, test
  result, contract invariant, and citation before opening or merging a PR.
- Do not cite unmeasured performance numbers or unverified external claims.

## 3. Contributor Credit on Re-implementation

- When a PR re-implements, adapts, or supersedes another contributor's patch,
  design, issue repro, or prototype, credit the original contributor explicitly
  in the PR description and commit message (for example, via `Co-authored-by:`
  using a GitHub noreply email and a link to the original issue or PR).
- Keep attribution factual and avoid persisting personal local paths or private
  contact information.

## 4. Engineering & Security Guardrails

All pull requests are checked against
[`contracts/ratchet-baseline.json`](contracts/ratchet-baseline.json) via
`node scripts/static-ratchets.mts --check`:

- **Zero `.sh` and zero `.mjs` scripts** (`ratchet-zero-sh-mjs`, hard-deny at
  `0`): Write all automation, verification, and tooling in typed erasable
  TypeScript (`.mts` / `.ts`) or Rust with `pnpm`. Also enforced by
  `scripts/check-hygiene.mts`.
- **Scoped search (`AWAI-4545`)** (`ratchet-no-broad-find-grep-du`, hard-deny
  at `0`): Avoid standalone `find`, `du`, `grep`, `egrep`, or `fgrep` in scripts
  and CI configs; use `git ls-files`, `fd`, or `rg` on scoped paths.
- **Secrets & PII (`ADR-0093`)** (`ratchet-adr-0093-secrets-pii`): Never commit
  real tokens, private keys, bearer credentials, emails, private IPs, or local
  home paths. Newly added lines are hard-denied at `0`; never touch port
  `8788`.
- **Runtime sync I/O & polling (`JUN-1876`)** (`ratchet-sync-io-and-polling`):
  Existing runtime sync I/O counts under `src/`, `host/`, `native/`, and `osdk/`
  are frozen monotonically and may only decrease.
- **File size cap** (`ratchet-max-file-lines`): Keep new source files at
  `<= 800` lines; existing files above 800 lines are pinned monotonically.
- **Runtime dependency allowlist (`KOTOBA-262`)**
  (`ratchet-unapproved-runtime-dep`): Never add, fork, or depend on `hermes*`
  (hard-denied even with `--allow-raise`). Any new runtime dependency must be
  explicitly approved and license-verified.
- **Explicit `unmeasured` (`AWAI-18` / `JUN-1876`)**
  (`ratchet-unmeasured-not-zero`, hard-deny at `0`): Never coerce `unmeasured`
  metrics to `0` or `"pass"`.
- **Execution plane & storage**: Awai VM / headless CLI verification runs on
  `gad` (`awai-vm-android`) with zero macOS GUI, Keychain, or TCC checks. Keep
  Cargo targets (`CARGO_TARGET_DIR`) on Extreme SSD rather than internal APFS
  `/`. Keep scripts under `scripts/` dependency-free (Node built-ins only).

## 5. Local Verification Commands

Run these checks before opening or updating a pull request (Node 22.18+ / 24.x):

```text
# Install locked dependencies (no lifecycle scripts)
pnpm install --frozen-lockfile --ignore-scripts
pnpm --dir osdk install --frozen-lockfile

# 7 canonical static ratchets (monotonic baseline guard)
pnpm run ratchets:check
pnpm run ratchets:test

# Deterministic N/10N block-read and mount performance contract
pnpm run perf:check
pnpm run perf:test

# Full host/OSDK/hygiene/scripts check suite
pnpm run check
```

If modifying Rust crates under `rust/`, run Cargo with `CARGO_TARGET_DIR` on
Extreme SSD:

```text
CARGO_TARGET_DIR="<extreme-ssd>/261201-development/cargo-target/awai-fs" \
  cargo test --locked --offline --manifest-path rust/Cargo.toml
```

Pull request CI is defined in [`.awai/ci.json`](.awai/ci.json) (`awai-vm/host`
and `awai-vm/rust`).

## 6. Security Reporting & License

- Do not open public issues for security vulnerabilities; report them privately
  to the maintainers following the organization security policy.
- Contributions are licensed under the [Apache License 2.0](LICENSE).
