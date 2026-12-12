---
sidebar_position: 1
title: Noname documentation
status: current
owner: platform
last_verified: 2026-11-14
---

# Build with Noname

Noname is an AI-native, declarative full-stack platform. Describe what you want, represent it as a spec, and execute it across UI, backend state machines, integrations, and vertical extensions.

## Choose a path

- **[Read the vision](concepts/vision)** — understand who we are building for and why.
- **[See how people and agents build together](concepts/human-agent-loop)** — learn the collaboration model.
- **[Orient an agent or contributor](get-started/agent-project-orientation)** — map the repository before changing code.
- **[Build your first store](get-started/build-your-first-store)** — complete the first working journey.
- **[Understand the architecture](concepts/system-overview)** — learn the reusable platform boundaries.
- **[Create an extension](how-to/create-an-extension)** — add domain-owned product behavior.

## Documentation types

This site follows Diátaxis:

- **Tutorials** teach a complete journey.
- **How-to guides** solve one practical task.
- **Concepts** explain how and why the system works.
- **Reference** documents exact contracts.

Historical implementation records and audit reports are kept under [History](history/overview), not mixed into the learning path.

## Current implementation authority

This site explains the platform as it is designed and how to work with it. It is not the day-by-day record. For
current status use [`CODE-VERIFIED-STATUS.md`](https://github.com/tomsebastiantom/noname/blob/main/docs/2026-10-23/CODE-VERIFIED-STATUS.md);
for what is being built next use [`IMPLEMENTATION-ROADMAP.md`](https://github.com/tomsebastiantom/noname/blob/main/docs/2026-11-07/IMPLEMENTATION-ROADMAP.md).
The repository's dated [`docs/`](https://github.com/tomsebastiantom/noname/tree/main/docs) tree holds the evidence
behind both, and the source and tests remain the implementation truth.

> **Scope note.** Pages on this site carry a `last_verified` date. A page older than the code it describes is a bug
> in the page, not a description of the platform. `pnpm docs:check` reports both stale pages and cited paths that
> no longer exist.
