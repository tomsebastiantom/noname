# Progress log

Running record of the audit remediation. Written to the repository so a fresh session does not have to reconstruct it from a conversation.

Measure at the start of every round, never from memory:

```
node scripts/build-closeout-sections.mjs      # register -> §48-§49
npx tsx scripts/build-work-queue.mts          # register -> WORK-QUEUE.md (attack order)
node scripts/build-audit-reconciliation.mjs   # register -> reconciliation
```

## 2026-12-02 — state at commit `7f5c4cde`

| | |
|---|---|
| register | **121 FIXED / 60 PARTIAL / 9 OPEN** |
| queue | 121 closed · **69 work items** · 0 owner decisions · 0 operational |
| full suite | 2612 tests (2599 passed, 13 skipped) |
| typecheck / biome | 0 / 0 across 1717 files |
| stack | api 3100 · edge 8787 · client 5173 · zitadel 8080 |

### Closed this cycle

`SRV-ID-02` (a) · `SRV-C-05` · `SRV-EX-06` steps 1–3 · `SRV-C-11` · `SRV-DO-04` · `AUTH-05` · `DOC-01` · `SRV-C-10` · `SRV-DO-01` · `VER-09` · `SRV-EX-02` · `SRV-ID-11` · `SEED-01`, plus the malformed-JSON-body 500 → 400 fix and the notifications/comms error sweep.

### Ratchets that enforce them

raw throws ≤ 1 · silent catches 0 · swallowed promises 0 · `eventBus.publish` sites ≤ 34 · module-scope `let` ≤ 35 · no bootstrap late-binding slots · one fetch wrapper · path literals and boundary casts locked (may only shrink).

### Next, in order

1. **`SRV-C-03`** outbox — table in the caller's transaction, relay generalising `machines/transition-relay.ts`, the 34 frozen publish sites, snapshot/rollback, browser walk.
2. **`CLI-09`** contracts at the 203 client sites, both ratchets down in the same commit.
3. **`SRV-EX-06` close-out** — policy into a package both `server` and `workers` import (10 importers measured), then runner parking via `next_step_at`, then the edge loop.
4. `§G` step 2 (`message/` then `delivery/`).
5. The 60 partials and 9 open rows, largest domain first.

### Operational things that are not code

- `SRV-ID-02`'s tuple rewrite is **dev-database only**; production needs the snapshot-then-rewrite in `OPS-TOOLING.md` at deploy time.
- Two ZITADEL port-forwards on 8080 and multiple `wrangler dev` instances are the environment faults this project keeps producing; kill all, start exactly one.
- A live error needs its **stack trace**: start the process with stdout redirected to a file, don't reason from a symptom (two rounds were lost to a wrong "2.1 s abort" diagnosis that was a dead edge).
