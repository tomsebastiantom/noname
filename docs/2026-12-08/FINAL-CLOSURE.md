# Final closure — backlog state, gates and walks (2026-12-09, closing round)

Merged SHA at closure: **`daab4070`+ L56 merge** (`main`; the exact head is in the last commit of the round). Stack: API `:3100`,
edge `:8787`, client `:5173`, Postgres `:30432`, S3 `:30900`, ClickHouse `:30124`, Redis `:30379`, ZITADEL `:8080`.

## Gates on the merged tree

| Gate | Result |
|---|---|
| `pnpm verify` (typecheck + biome + contracts + full vitest) | **exit 0 — 812 files, 5357 tests passed, 60 skipped** (after L54); the L56-specific suites and a final full run are recorded in the round's commits |
| `pnpm -r build` | **exit 0** (server + client) |
| `node scripts/verify-ui.mjs` | **6/6 ALL PASS** |
| **A5 money path** | cart **201** → add **200** → real Stripe checkout **200** → signed paid → **`paid`** → refund → **`refunded`** → invalid **400** |
| **G3 signup** | 202 → verify 200 → **ready with all five steps incl. `invite`** |
| **A6 sweep** | scheduled `replay-retention-sweep` enabled (1-min), observed live: dry-run 25 = applied 25 (182→157), converge 0, orphan test deleted 6 blobs → next tick removed exactly 6 rows (157→151) — `WALK-A6-SWEEP.md` |
| **L37 policy panel** | effective 8-agent table, override save, kill-switch stop/clear **PASS**; `Clear override` fixed by L55 and re-walked (Inherited, DB `{}`, reload) |
| **L37-1 drafts review** | diff/approve/apply/drift/parked-release **PASS** (`walk-h.md`); its three findings fixed by **L56** (page-route shadowing P1, queue labels, queue race) |

## F4 (six agents) — VERIFIED

Analyst, audience, site_builder, localization, ops, migration on one tool seam; walks W-F4-1…6: five PASS, audience
apply PASS with the membership tail environment-blocked (no identified actor; provider events can't be emitted over HTTP).
The consolidated review's P1s were closed by **L54** (translation envelope, 0060 rehearsal + parent-failing test) and
**B3** by L37 walks + `pnpm -r build`. Migrations **0059** (draft-kind enum) and **0060** (last L34 rename miss) applied.

**A5 smoke on c018530:** cart **201** → add **200** → real Stripe checkout **200** → signed paid → **paid** → refund **200/200** → **efunded rev 7** → invalid **400**.

## Backlog — only owner rows remain

| Row | State |
|---|---|
| **A6** | **VERIFIED** (sweep observed live) |
| **C3** | **DONE owner-attested** (bucket proof by owner; no agent evidence for the bucket) |
| **E5, E6, E7, G4** | SUSPENDED by owner (2026-12-05) |
| **G2** | DEFERRED by owner (2026-12-08) |
| **E3 live observation, R-01/R-04** | DEFERRED by owner |
| **H1, H2, H4** | SKIPPED by owner (2026-12-09) |
| **W6, W11** | SKIPPED by owner (2026-12-08) |

Every other row is VERIFIED with a recorded walk (`WALKS.md`, `WALK-A5-CUTOVER.md`, `WALK-G3-SIGNUP.md`,
`WALK-A6-SWEEP.md`, `WALK-L37-PANELS.md`, `walk-a.md` … `walk-h.md`).

## Recorded follow-ups (not blockers; each has a named owner target)

- client agent-registry card needs `orgId` in `authSessionStatusSchema` (contract decision);
- `readAnalytics` delegator-grant check (pre-F4 editor path);
- W-F4-1 mock yields 2 drafts vs the plan's 3; `engine.define` authors no workflow document (plan §10 premise amended in
  the ledgers); `readExternalSite` live success needs a fixture integration; redirect purge-on-publish is a P2 (60 s TTL
  bound, recorded); `needsHumanReview` is instruction-only; audience preview read (§7.4) absent;
  duplicate `layout/home/live` rows; rapid-reorder duplicate rows client-side; schedule pause/pattern/dry-run changes reach
  BullMQ at the next worker boot (pre-existing, recipe recorded).
