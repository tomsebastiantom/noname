# Pending work, explained (for every participant)

Written 2026-12-09 by the coordinator. Everything below is why an item is not done yet, what it is blocked by, and who
owns it. If your lane is named, this is your contract; if you are waiting, this is why.

## 1. Done and verified

| Row | Evidence |
|---|---|
| **A5** workflow cutover (documents are the only computer; XState + shadow deleted; start pin; retirement blast radius) | `l31-merged`, estate gate 324/324 edges mismatch 0, `docs/2026-12-08/WALK-A5-CUTOVER.md` |
| **G3** self-serve signup (edge policy, single-use 24 h CAS, resumable retry, invite persistence) | `l32-merged` + `l35-merged`, `docs/2026-12-08/WALK-G3-SIGNUP.md` |
| **E-06** checkout credentials (bearer forwarding + publishable-key contract) | `l33-merged`, real Stripe session created live |

## 2. In flight (do not start competing code lanes)

| Lane | Work | Why it must be alone (code) |
|---|---|---|
| **L34** | hard rename to `runtime`/`aggregate_*` (one migration, no compatibility) | it renames shared vocabulary across machines/workflows/contracts/client/bootstrap/seeding — any parallel code lane would collide; **it is the gate for all F4 build lanes** |
| **walk-a** | W1 collab, W4 comments, W5 trace, W8/W12 purge (browser) | read-only against the running stack; safe in parallel |
| **walk-c** | W9 capture, W10 share, W13 recording/restart, W14 budget, W7 drafts (API/S3/ClickHouse/Redis) | read-only; safe in parallel |
| **f4-plan** | plan for the six missing agents | read-only design doc |

`walk-b` (W2 forms remainder, W3 AI remainder) waits for **walk-a** because there is one built-in browser: two browser
lanes would fight over the same tab.

## 3. Pending, with the reason it is pending

### Group A — **verification only** (code exists; the walk proves it)

| Item | Why pending | Owner | Next action |
|---|---|---|---|
| W1, W4, W5, W8/W12 | need the running stack + browser; they queued behind A5/G3 merges because mutation would have invalidated them | walk-a | run now; defects become fix lanes |
| W2/W3 remainder | same; single browser lane | walk-b (after walk-a) | run |
| W9, W10, W13 (fresh recording), W14 (budget raise/expiry), W7 | need S3/ClickHouse/Redis/workers; earlier blocked by cluster I/O resets | walk-c | run now |
| W6, W11 | **skipped by owner** (2026-12-08): verifying an already-working path, expensive to stage, low information | — | nothing |
| H1, H2, H4 | **skipped by owner** (2026-12-09): dev-only S3 signature/credentials limits, no rotation, not tested | — | nothing |

### Group B — **build**, blocked on L34

| Item | Why pending | Owner | Next action |
|---|---|---|---|
| **F4 — six agents** (site builder, audience, migration, localization, ops, analyst) | deliberately sequenced **after** A5/G3, because agent tools and prompts reference the machine vocabulary L34 is renaming right now; building before it would mean writing the same code twice | f4-plan → L36…L41 | plan lands now; dispatch lane 1 when L34 merges |
| D2/D5 leftovers | the walks (W10/W11) are what reveal the remaining gaps; fixing blind would guess | coordinator after walk batches | fix lanes from findings |

### Group C — **owner/ops** (an agent cannot close these; secrets or infrastructure)

| Item | Why pending | What exactly is needed |
|---|---|---|
| **A6** | enabling scheduled sweeps is an operator action on a live deployment | owner runs the enable step / confirms schedule |
| **C3** | R2 live export needs real bucket credentials | owner supplies credentials (H2) — otherwise skipped |
| **EXT-02** | production bucket policy + versioning needs the real bucket | owner applies policy (H1) — otherwise skipped |
| **E4** | hardening apply + restore rehearsal touches real infra | owner window for apply + restore |
| E3 live observation / V4 extras | **deferred by owner** | re-scope if wanted |
| R-01/R-04 | **deferred by owner** (replay ledger polish) | re-scope if wanted |

## 4. Why this order (not arbitrary)

1. **A5 and G3 first** — they were the two epics that changed shared surfaces; leaving them unmerged made every other
   walk provisional.
2. **L34 alone** — a rename is the one change where a parallel lane guarantees conflict; it also unblocks F4 cleanly.
3. **Walks in parallel** — read-only, independent of the rename, and they are what convert "BUILT" to "VERIFIED".
4. **F4 after L34** — the agents consume capabilities and tool names that the rename fixes; building now would be rework.

## 5. Definition of done for the whole goal

Every non-suspended backlog row is either **VERIFIED with a recorded walk from the merged SHA**, or **SKIPPED by explicit
owner decision** (W6, W11, H1, H2, H4, plus the deferred E3/R-01/R-04/A5c was decided and is being executed). F4 must be
built and each of its six agents walked. Ops rows (A6, C3, EXT-02, E4) can only be closed by the owner.
