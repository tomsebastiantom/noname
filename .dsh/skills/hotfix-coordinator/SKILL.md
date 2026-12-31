---
name: hotfix-coordinator
description: >-
  Hotfix/incident playbook for the shared change-coordinator: starts from a reproduction and owner authorization, uses one small urgent lane, root-cause test and targeted review, merges via the lead service, and verifies the fix live. States current queue/priority and break-glass limits.
whenToUse: >-
  When coordinating an incident fix or urgent production-affecting change that needs no RFC/backlog lane plan.
---

# Hotfix coordinator — incident/urgent-fix playbook

Read `AGENTS.md` and the contract first; load `change-coordinator`, then this file, then the host overlay. Contract
rules (root cause, no compatibility/legacy shortcuts, tests, review, ownership, evidence) still apply; this file adds
only hotfix deltas.

## Start

- Inputs: incident/reproduction (exact failing request/row/DB evidence), affected surface, expected behaviour and
  **owner authorization/priority note**. No RFC is required, but the reproduction path and fix goal are pinned.
- Record the incident + decision in the coordinator ledger/`discoveries.md` as appropriate.

## Hotfix deltas

1. **Scope:** one small lane with the narrowest correct root-cause fix and a parent-failing test; no unrelated
   refactor/feature. Reuse the contract's worktree reservation rules.
2. **Review:** contract review policy still applies (Standards/Architecture incl. DDD checklist + Spec; docs-only
   one reviewer; delta for fixes; reviewers read-only, no gates).
3. **Merge:** submit `lead request --kind merge` through the lead service merge train. **Current limit:** the
   service queue is FIFO — there is no hotfix priority/jump or preemption, so an urgent request waits behind queued
   merges/gates unless the owner uses the future break-glass path. Do not bypass the service or push `main`
   directly, and do not weaken gates.
4. **Verify:** live walk the fixed surface through the service walk window (claim → DSH-sidebar browser → complete
   with evidence), from the merged SHA/stack refresh. A failed walk reopens the fix task.
5. **Close:** record incident/reproduction, root cause, fix SHA, gates, walk evidence, residual D-rows and any
   follow-up; update the coordinator ledger. Ship no compatibility shim or legacy path.

**Pending owner/service capabilities (state them, do not invent them):** hotfix priority/preemption in the service
queue; remote `origin/main` push-right ruleset/scoped credential; owner-held break-glass credential/runbook for when
the service itself is down or misconfigured. Without those, an incident still goes through the same service
ownership/gates, and `lead start --takeover` is only the recorded service handoff, not a bypass of verification.
