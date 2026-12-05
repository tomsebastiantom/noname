> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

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

## 2026-12-02 � `SRV-C-03` outbox: what the code actually requires

Investigated before writing anything, because the shape of the remaining work decides whether it can be split:

- The existing `machines/transition-relay.ts` is **not** a parallel table: `commitTransition` writes the transition row *inside* the state-change transaction, and
  `published_at` marks delivery. That works because the durable record of "this happened" is already a business row (Spring Modulith's registry pattern,
  cited in its own docstring). Most events have no such row.
- All **34** publish sites are `void eventBus.publish(...)` called **after** the write returns � none of them has a transaction handle to write an outbox row
  into. So an outbox added now would be a module with no caller, which the rules forbid.

Sequence that keeps every step green and used:

1. `outbox` table (`0040_outbox.sql`): `id`, `org_id`, `event`, `payload jsonb`, `occurred_at`, `published_at`, `attempts`, plus an index on
   `(published_at, occurred_at)` for the relay scan.
2. `platform/outbox/` � a store **port** that takes the caller's transaction handle (`enqueue(tx, event)`), a `claimDue`/`markPublished` pair, memory and
   postgres adapters, and a relay that is `transition-relay` generalised (interval, settle, batch, metrics, `noteSwallowed`), with tests proving at-least-once
   and the settle window.
3. **First real caller**: a documents service method that already opens `db.transaction` (`adapters/postgres.ts` has two) needs its publish moved inside
   that transaction via the port. Only then does the table have a writer.
4. Then the remaining services, domain by domain, each commit replacing `void eventBus.publish` with `enqueue(tx, �)` plus the relay's delivery � the
   evidence-immutability and Keto tooling docs already state the snapshot/rollback habit this follows.
5. Browser walk last: checkout, an admin write that publishes, a scheduled sweep.

Rollback for the table itself is `DROP TABLE outbox;` and is safe while step 3 has not landed; once a service writes to it, the rollback is to stop
consuming and leave the rows (they are append-only and harmless).

### `SRV-C-03` � where the first outbox writer can actually go

Every transaction in the domain code, measured (these are the only places an outbox row can be written atomically with its cause):

| file | what it does |
|---|---|
| `notifications/broadcast-store.ts:108` | creates a broadcast � the best first caller: one business row, one event, and the service already publishes after it |
| `notifications/backfill.ts:33` | bulk contact backfill |
| `notifications/adapters/postgres-contacts.ts:167` | contact upsert |
| `audiences/adapters/postgres.ts:120,222,331,572` | audience create/update/membership |
| `documents/adapters/postgres.ts:276,346` | page publish and move |
| `attestation/adapters/postgres.ts:85`, `evidence/adapters/postgres.ts:149`, `machines/adapters/postgres.ts:120` | already-atomic operations |

Plan for increment 2, in order: `outbox` table + `0040_outbox.sql`; `platform/outbox/` port (`enqueue(tx, event)`, `claimDue`, `markPublished`) with postgres and memory adapters; **first caller `notifications/broadcast-store.ts`** � its event moves from post-write `eventBus.publish` to `enqueue(tx, �)` in the transaction it already opens, with the relay (built on `platform/relay/loop.ts`) delivering it. Increment 3 is the rest of the table above, domain by domain, then the browser walk.

The machines path stays as it is: its transition row already is the outbox entry (Spring Modulith registry), so migrating it would add a second source of truth for the same fact.


## 2026-12-02 — post-extraction verification (SRV-C-01 at 769 lines / 13 mounts)

Route wiring after twenty-three extractions, verified over HTTP because the built-in browser pane was unresponsive:

| surface | result |
|---|---|
| `/health` (client proxy and API) | 200 |
| `/api/edge/schema/yogastore` | 200 |
| `/api/tenants/resolve/yogastore` | 200 |
| `/api/flags`, `/api/documents/layout`, `/api/eval/checks` | 401 — **wired, auth required** |
| `/admin/settings/scope`, `/login`, `/` (SPA document) | 200 |

No 404 anywhere: every mount that moved into `routes/` still resolves. That is the specific regression the extractions could have caused — the
`mount-uniqueness` guard catches duplicates, but only a live request proves the mount is reachable.

**Tool fault, recorded rather than excused:** the sidebar browser returned "内置浏览器在 30 秒内没有响应" for `browser_tabs`, `browser_page` and a
fresh `browser_control open` within the same minute that curl answered 200. So the walk is **not** evidence of a working UI, only that the HTTP surfaces are
wired; the UI walk remains outstanding for the next round with a working pane.


## 2026-12-02 — build gates after the extractions

| gate | result |
|---|---|
| client `rspack build` (production) | **green**, 2 warnings — both bundle-size (vendor 925 KiB, main 557 KiB) |
| edge `wrangler deploy --dry-run` | **green**, 1393.27 KiB / 233.14 KiB gzip |
| `check-contracts` | 117 unvalidated responders, 18 wire-named interfaces — unchanged |

Both warnings are size, not correctness: no missing `include` entry, which is the failure mode that produces a blank page. The edge build needed its
`--outdir` **inside the workspace** — writing to `%TEMP%` or the user profile is denied by the sandbox and reports "Access is denied", which reads like a
compile error and is not one.

The sidebar browser answered nothing again (four attempts over two rounds: `browser_tabs`, `browser_page`, `browser_control open`), so the UI walk stays
outstanding. This round establishes that the artifacts build; it does not establish that the UI renders.


## 2026-12-02 — a guard that was written and withdrawn (SRV-C-04 follow-up)

Two rounds ago a commit closed `SRV-C-04` in the tree and left its row `PARTIAL`; the script had thrown before the register write, and the follow-up commit staged
only code. It was caught by **reading the register**, not by a test.

So I wrote the test: *if a row's evidence announces a closure, its status must be FIXED*. Against the real register it flagged five rows, and four were correct:

| row | why it is honest |
|---|---|
| `SRV-ID-02` | closed part **(a)** with a closure marker, still carries `Remaining:` for part (b) |
| `LAY-06`, `SRV-C-09`, `SRV-CM-04`, `SRV-ID-07` | FIXED, quoting historical `Remaining:` text while describing what changed |

The convention is therefore **not** "one closure marker ⇒ row closed", and a guard built on my assumption would either force five honest rows to be rewritten or cry
wolf. A guard that produces false reds gets ignored, and then the real failure passes unnoticed — strictly worse than no guard.

**Withdrawn, with the rule it leaves behind:** a status flip and its evidence ship **in the same commit**, and a stale row is caught by reading the register after the
commit rather than by trusting a script's success message. If this is ever automated, the register needs a machine-readable closure field first — not a regex over
prose.


## 2026-12-02 — session close-out (state for the next session)

**Measured at commit `67720c5a`:** register **129 FIXED / 58 PARTIAL / 3 OPEN** (from 121/60/9 at the session's start); 60 queue items; 0 owner decisions.
Gates: workspace typecheck **0**, biome **0** across 1746 files, contracts census **117 unvalidated / 18 wire interfaces** (unchanged — no contract work this session),
full suite **2629 passed, 13 skipped (2642)**. `bootstrap.ts` **767 lines / 13 mounts** (from 1251/33), ratchet at 767.
Live stack all four up: api 3100 (health 200), edge 8787, client 5173, zitadel 8080 (its port-forward died once and was restarted).

### Closed this session

`SRV-C-05` (raw throws 124 → 1, silent catches 103 → 0), `SRV-C-06` (module-scope `let`s 44 → 0, ceiling at 0), `SRV-ID-02` (the S1 cross-tenant Keto flaw:
snapshot, data rewrite, boundary rejection, isolation test, UI confirmation), `CLI-04`, `CLI-06`, `EVAL-03`, `EVAL-10`, `SRV-ID-10`, `EXT-11`, `SRV-CM-10`
(comms credential cache), `SRV-C-01` (the god module, 23 increments), `SRV-C-04` (the documents-table port, 8 increments). `BSDK-10` advanced to its parked half only.

### Three OPEN rows — what each actually needs

1. **`SRV-C-03` outbox.** The relay loop is already shipped (`platform/relay/loop.ts`, `createRelayLoop`, `positiveEnvMs`). Missing: the `outbox` table
   (`0040_outbox.sql`), a port with `enqueue(tx, event)` / `claimDue` / `markPublished`, postgres plus memory adapters, and **a first writer that owns a
   transaction** — `domains/evidence/adapters/postgres.ts`'s `appendRecord` is the natural one (single insert today, so wrapping it plus an enqueue in
   `db.transaction` is a small, honest change). Snapshot/rollback must be stated; the browser walk needs checkout, an admin write that publishes, and a scheduled sweep.
2. **`CLI-09` contracts boundary.** 203 client call sites; **big-bang by recorded decision — do not slice.** Both ratchets (boundary casts 91, `/api/` literals
   140) come down in the same commit.
3. **`EXT-06` rspack offload.** Builds run in-process at `CATALOG_WORKER_CONCURRENCY` (default 2) in `domains/tenant/worker.ts`; the compiler is built in
   `domains/tenant/adapters/bundler.ts` (~`rspack({...})` around line 133) with `withBuildTimeout` for disposal. Offloading means a worker thread with a message
   protocol and disposal on timeout — its own project, not a slice.

### Obligations carried forward (stated in the tests themselves, so they cannot be lost)

- ~~`bootstrap-size` returns to ≤769~~ — **discharged and beaten**: 767, ratchet lowered to 767.
- None open. The register's rows each carry their own next concrete action.

### Operational traps found this session, all hit for real

1. **`biome check --write --unsafe` renames unused identifiers** (`invalidateCommsCache` → `_invalidateCommsCache`) — safe fixes applied *before* a call site
   exists break the code later. Add the call site first, or re-check after.
2. **A script that throws between two writes leaves the second one uncommitted.** A closure commit landed code without its register row; the row read PARTIAL while
   the tree was done. Verify the artifact after a scripted commit — never the script's success message.
3. **Path-keyed tests break on extraction, every time** (three this session: `sweep-limit`, `commerce-evidence-permissions`, `tenant-purge-order`). Grepping
   `bootstrap.ts` in a test makes the test a fixture of the file layout; only the **full suite** finds these.
4. **Ports expose mocked tables.** Five times a fixture had to move from "what the db returns" to "what the adapter knows", and every miss failed loudly by name.
   The clearest case: a test mocking two queries had one mock silently consumed by another read after the first stopped being used.
5. **`wrangler deploy --dry-run` cannot write outside the workspace** — "Access is denied" reads like a compile error; `--outdir` must be inside the repo.
6. **The sidebar browser can die at the GUI level** (four attempts, two rounds, 30 s timeouts) while curl answers 200. It is a tool fault; record the walk as
   outstanding rather than excusing it, and verify HTTP surfaces meanwhile (public 200, authenticated 401, no 404s).

### Rejected this session, with the reason recorded

A **closure-agreement guard** for the register (evidence announces a closure ⇒ status must be FIXED) flagged five rows, four of them honest (`SRV-ID-02` closed part
(a) and still carries `Remaining:` for (b); four FIXED rows quote historical `Remaining:` text). Withdrawn rather than shipped — a guard that produces false reds
gets ignored. Automating it needs a **machine-readable closure field**, not a regex over prose.


## 2026-12-02 — correction to the close-out above: which rows are actually OPEN

The close-out section names `SRV-C-03`, `CLI-09` and `EXT-06` as "the three OPEN rows". **That is wrong.** At commit `ce22d908` the register reads
**131 FIXED / 57 PARTIAL / 2 OPEN**, and the two OPEN rows are:

| row | what "open" means here |
|---|---|
| `SRV-CM-03` | *"no outbox for comms; delivery insert + queue add remain two unreconciled steps"* — the comms half of the outbox, so it closes **with** `SRV-C-03`'s transactional-outbox work, not before it |
| `WRK-01` | secret literals in runtime files *"untouched pending rotation"* — an **owner-side operational action** (rotate the live credentials, then rewrite the literals). A coding round cannot do this without rotating real secrets |

`SRV-C-03` (outbox, server side), `CLI-09` (contracts boundary) and `EXT-06` (rspack offload) are **PARTIAL** with a named remainder each — they are the queue's head
because they are the largest remainders, not because of their state word.

**What this means for the next session, stated plainly:**

1. The only genuinely open *code* work is the outbox — and it is one piece: table, port, adapters, a transaction-owning writer (evidence append is the natural first),
   then migrate the comms delivery path so `SRV-CM-03` closes in the same round. The relay loop already exists.
2. `WRK-01` needs a human: rotate the credentials, then the literals can be rewritten and the row closed. It is the one item in this pack that a session cannot
   finish alone, and the register should say so where it says OPEN.
3. Everything else is 57 partials with named remainders, ordered in `WORK-QUEUE.md`.

**Meta-lesson from the last three rounds, recorded because it cost four artifacts:** a script reporting success is not evidence. Three register writes and one push
silently did not land in this session, and every one was caught only by reading the artifact — the file on disk, the remote hash, the generated queue. The
verification is now part of the routine: compare `HEAD` to `origin/main` after pushing, and re-read a register row after writing it.
