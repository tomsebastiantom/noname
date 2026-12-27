# Contributing to noname

Thanks for taking the time. This document covers what you need to know before opening a pull request.

## Before you start

- **Small fixes** — typos, docs, obvious bugs — open a PR directly.
- **Anything else** — open an issue first and describe the change. It is cheaper to disagree about a
  design in an issue than in a 900-line diff.
- **Architecture-level changes** — the repo keeps dated design records under `docs/`. Read the recent
  ones that touch your area before proposing a different shape.

## Set up

Follow the [Quick Start](README.md#quick-start) in the README: Bun 1.5+, a container runtime, then
`bun install`, `podman compose up -d` (or `docker compose up -d`), and the init scripts.

## Checks your PR must pass

Run these from the repo root before you push:

```bash
bun run lint        # Bun lint — lint scripts and packages
bun run format      # Bun fmt — format scripts and packages
bun run typecheck   # Bun check — all packages
bun run test        # Bun test — unit and integration tests
```

`bun run fix` applies Bun's automatic lint and format fixes. Keep the diff focused: a formatting-only change mixed into
a feature change is hard to review and will be sent back.

## Commits and PRs

Commits follow **conventional commits**, scoped to the area touched:

```text
feat(edge): mint and verify a signed identity assertion
refactor(signing): one Ed25519 primitive for both key families
docs(2026-11-21): record the licensing decision
```

Keep each commit reviewable on its own. In the PR description, say **what changed, why, and how you
verified it** — the test you ran, the behaviour you observed. "Tests pass" is not a description.

## The CLA — required

Every contributor must accept the [Contributor License Agreement](CLA.md) before a pull request can be
merged. This is a one-time step that covers all your future contributions to the project.

- On your first PR, a bot comments with a signing link. Sign in, accept, done.
- If you contribute **as part of your job**, your employer signs **Part B** of the CLA (a corporate
  CLA). Ask your legal contact; it is a short, standard document.
- You keep your copyright. The CLA grants the project owner a licence broad enough to relicense future
  releases — for example to move from Apache-2.0 to a source-available licence, or to offer commercial
  terms. Without it that option closes the moment outside code is merged.
- A `Signed-off-by` line is **not** a substitute for the CLA. The Developer Certificate of Origin
  certifies where code came from; it does not grant relicensing rights.

If a bot has not commented on your PR after a day, ping a maintainer — the check occasionally needs a
manual nudge.

## What happens to your contribution

The project is distributed under the **Apache License 2.0** (see [LICENSE](LICENSE)). Your contribution
goes out under that licence, and the CLA additionally lets the project owner license it under other
terms later. Attribution is kept in the commit history and in `NOTICE` where practical.

## Security

Do not open a public issue for a vulnerability. Report it privately to the maintainer — see the
repository profile for the current contact — and allow time for a fix before disclosure.
