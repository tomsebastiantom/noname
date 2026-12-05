> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Tech debt assessment — 2026-11-27

> **Status 2026-11-28 — snapshot, not a live register.** This document records the measured state of 2026-11-27
> and is not updated. For what is fixed, partial, open or deferred — with evidence per finding — read
> [FINDINGS-STATUS.md](../2026-11-28/FINDINGS-STATUS.md). R4a (dead rich-text vocabulary + validator) is closed;
> R1/R2/R3/R5/R6 and R4b remain open.

> **Date:** 2026-11-27 · **Mode:** Tech Debt Assessment · **Scope:** the whole repository — all 17 workspace
> packages, 26 `packages/server/src/domains/*` domains, 1,291 tracked `*.ts`/`*.tsx` files
> (`git ls-files 'packages/**/*.ts' 'packages/**/*.tsx'`; untracked build output, including
> `packages/workers/.wrangler/`, is excluded).
> **Status:** assessment only. No source file changed, no fix applied.
> **Method:** static analysis of the tracked tree — an import-graph build (`node`, AST-free regex over
> 1,292 files, relative specifiers resolved to files), a Tarjan SCC pass over value-only and type-only
> import edges, a 12-line-window shingle pass for cross-file duplication, a brace-matched function-length
> pass, and a symbol-reference pass for unreferenced exports. Every finding below names the file, the line
> and the measurement that produced it. Numbers are reproducible with the commands in *Reproducing* below.
> **Not executed:** the workspace test suite was started and did not finish inside this pass; no typecheck,
> build, load or security test was run. No result from them is part of this document's evidence (see
> *Not verified*).

**Health Score:** 67/100

The repository's debt is structural, not stylistic: the domain graph is one 27-unit runtime cycle, 81% of
cross-unit imports reach past the owning module's public surface, and the collaborative-editing protocol
now has two live owners on either side of the wire. The single most valuable move is to make the domain
`index.ts`/`ports.ts` the only importable surface and break the three proven mutual pairs — everything
else in this report gets cheaper once that gate exists.

---

## Findings

### 🔴 Critical

**[R5] Dependency Disorder — the server's 26 domains are one dependency cycle, not a layered graph (Critical)**
Symptom: a Tarjan SCC pass over value-only import edges (type-only imports erased, so the result is what the
runtime actually loads) returns **one strongly connected component of 27 units**: `pkg:server`,
`server:shared`, and every domain except `ai-generation` (28 units if type-only edges are counted). There is
no ordering of the domains; every one is reachable from every other. Three production mutual pairs were read
to confirm the cycle is not an artefact of the analysis: `domains/auth/asset-url.ts:1` imports
`../documents/contracts` while `domains/documents/routes/assets.ts:5` imports `../../auth/deny-unless`;
`domains/auth/platform-access/api.ts:6` imports `../../release/platform-guard` while
`domains/release/api.ts:5` imports `../auth/deny-unless`; `domains/collab/richtext-yjs-room.ts:8` imports
`../agent/collab/agent-richtext-yjs-editor` while `domains/agent/collab/agent-layout-collab-session.ts:7-12`
imports six modules from `../../collab/`. One file-level value cycle also exists in the client editor:
`editor/registry.ts:20` → `components/shell/EditPageView.tsx:9` → `hooks/use-edit-page-orchestration.ts:18`
→ `hooks/use-editor-session-data.ts:12` → `editor/registry.ts`.
Source: Martin — Clean Architecture — Acyclic Dependencies Principle (ADP); Brooks — The Mythical Man-Month, Ch. 4: Conceptual Integrity.
Consequence: a domain cannot be compiled, tested or extracted on its own — importing `domains/auth` loads the
documents contracts, which load `server/shared`, which loads `server/drizzle`. Module evaluation order, not
design, decides what a domain sees at boot. The boundary rule the 2026-11-27 analysis proposes (`A-04`: allow
imports only through a domain's public ports) cannot be adopted as written, because **663 of 820** cross-unit
imports (81%) already bypass `index.ts`/`ports.ts`; turning the rule on today fails on two thirds of the
graph, which is the reason to do it in one deliberate pass rather than as a lint toggle.
Remedy: declare and enforce one surface per domain (`domains/<x>/index.ts` plus `ports.ts`), and add an
architecture check that fails on any import of `domains/*/(?!index|ports)`. Break the three named mutual pairs
first, because each is small and each is a real inversion: move `iconUrlFromAsset` into
`domains/documents` and have `auth/asset-url.ts` re-export it; make `release/platform-guard` a port that
`auth` owns and `release` implements; move the agent editor adapter out of `collab` or behind a `collab/ports`
interface. Then fix the client editor cycle by having `EditPageView` import `editorRegistry` from
`editor/registry` only after `registry.ts` stops re-exporting the shell (the shell can be registered at
`main.tsx`). Debt intent: **accidental** — no document records this as a decision, and each edge looks
locally reasonable.

### 🟡 Warning

**[R2] Change Propagation — `server/shared` is a 407-site change hub, and tenant binding is the payload (Warning)**
Symptom: 407 cross-domain import statements target `packages/server/src/platform/*`. The three hottest are
`shared/domain-error` (111 sites), `shared/respond` (56) and `shared/org` (45). `shared/org` is where
`getOrgId` lives, i.e. the tenant decision is re-stated at 45 call sites instead of being resolved once.
Source: Fowler — Refactoring — Shotgun Surgery; Hunt & Thomas — The Pragmatic Programmer — Orthogonality.
Consequence: changing the shape of `respond`'s success envelope, or the way the acting org is derived,
edits between 45 and 111 files spread across all 26 domains, and every one of those edits is a place a
tenant check can be dropped silently. This is the mechanism behind the prior audit's finding that tenancy is
enforced by convention rather than by construction; the number here is what "by convention" costs per change.
Remedy: shrink `shared/` to pure, tenant-agnostic helpers (pagination, slug, scalar coercion) and replace
`getOrgId(c)` at call sites with one request-context middleware that the capability/route layer reads. A
change to tenant resolution then lands in one file, and the "does this handler check tenancy" question becomes
visible in a diff. This is deliberate design, not a shortcut — the burden is the 45 hand-threaded
call sites, not the existence of a kernel.
Debt intent: **intentional** (a shared kernel is a chosen design) — with no recorded payback plan for the
tenant half.

**[R3] Knowledge Duplication — the collaborative-editing protocol has two live owners (Warning)**
Symptom: the client and server each carry their own copy of the same collab protocol, and both copies are
live: `editor/collab/automerge-spec.ts` (275 lines, imported by `editor/collab/use-layout-collab.ts:6`) versus
`domains/collab/automerge-spec.ts` (291 lines, imported by `domains/collab/layout-room.ts:13` and
`domains/agent/collab/agent-layout-collab-session.ts:7`); `editor/collab/presence.ts` versus
`domains/collab/presence.ts`; `await-collab-doc-handle.ts`, the `layout-collab-ws-adapter` /
`layout-collab-ws-client` pair, and the tiptap extension list (`components/rich-text/tiptap-extensions.ts`
versus `domains/agent/collab/richtext-tiptap-extensions.ts`). The
12-line-window shingle pass counts 110 duplicated windows for the automerge spec, 29 for the tiptap extension
list, 18 for presence, 17 for the doc-handle helper, 10 for the ws pair. The copies have already diverged
structurally: the client's `presence.ts` exports a `CollabPresenceUpdate` type the server's does not, the
client file holds `applyAutomergeSyncMessage` (`presence`/sync receive + reply) while the server copy does
not, and the server's `parseCollabPresenceClientMessage` clamps cursors to 50,000 and display names to 120
characters where the client applies no bound.
Source: Fowler — Refactoring — Duplicate Code · Parallel Inheritance Hierarchies; Hunt & Thomas — The Pragmatic Programmer — DRY.
Consequence: adding one field to a peer — the ordinary next change in a presence UI — means editing two files
in two packages, and the failure mode when one is missed is silent: the server's parser drops an unknown
field, the peer renders without it, and nothing errors. Adding one sync message means porting the receive/reply
logic into the copy that lacks it. This is the same class of drift `RFC-CLEANUP-001` fixed for
`CapabilityContext` — "one definition, one import" — repeated for a whole subsystem.
Remedy: move the wire types and the pure parse/serialize functions into one package (`@noname/documents` owns
document/layout vocabulary; `@noname/contracts` if the surface must be shareable), leave only transport in
each side, and delete the copies in the same commit — the repo's own precedent is `RFC-CLEANUP-001` §9, where
the edge schema response became one zod schema with an inferred type.
Debt intent: **accidental** — the copies grew because the client cannot import a server domain, which is a
symptom of the R5 finding above.

**[R1] Cognitive Overload — 148 functions exceed 50 lines, 22 exceed 200, and the composition root is one 851-line function (Warning)**
Symptom: a brace-matched scan of 2,438 function blocks across the 1,291 tracked sources finds **148 over 50
lines, 67 over 100, 22 over 200**. The leaders are `bootstrap.ts:142 createApp` (851 lines in a 931-line
file), `domains/documents/adapters/postgres.ts:26 createPostgresDocumentStorage` (635),
`domains/audiences/adapters/postgres.ts:29 createPostgresAudienceStorage` (612),
`domains/collab/layout-room.ts:110 createLayoutCollabRoomManager` (492), and
`client/src/admin/components/audiences/AudiencesAdmin.tsx:460 AudienceDefinitionPanel` (438).
Source: McConnell — Code Complete, Ch. 7: High-Quality Routines; Fowler — Refactoring — Long Method; Ousterhout — A Philosophy of Software Design, Ch. 4: Modules Should Be Deep.
Consequence: the top three are exactly the files every feature touches — one composition root and the two
storage adapters that every document and audience change has to pass through. A 600-line factory mixes row
mapping, transaction boundaries and cache invalidation at one indentation level, so a reviewer cannot tell
whether a new statement belongs to the decision they are reviewing. Note that the prior registers measured
*file* size (`A-01`, `Q-01`); at function granularity the concentration is sharper than the file listing
suggests, because three of the largest files are a single function.
Remedy: extract per-domain registration functions from `createApp` (the `A-01` remedy, unchanged), and split
the two adapter factories along their aggregate boundary — entry read/write, revision history, asset
resolution — each returning a narrower interface. Measure with `max-lines-per-function` in biome after the
split, set to the current 99th percentile, so the cap ratchets down instead of forbidding new work.
Debt intent: **accidental**.

### 🟢 Suggestion

**[R4] Accidental Complexity — a dead rich-text vocabulary and the dead validator it feeds are still in the tree (Suggestion)**
Symptom: `packages/server/src/domains/documents/richtext.ts` (67 lines) has no importer anywhere in `packages/`
except `packages/server/src/domains/documents/validator.ts:3,9`, and that `validator.ts` (161 lines) has no
importer at all — the live path uses `domains/documents/validation/validator.ts`, imported by
`domain.ts:8`, `service.ts:11` and `services/content.service.ts:10`. The two validators disagree with each
other: the dead one validates `reference` as `{ entryId }` with `.passthrough()` and `media` as
`{ assetId }`, while the live one validates `{ documentId }` with `.strict()`.
Source: Fowler — Refactoring — Lazy Class · Speculative Generality; Ousterhout — A Philosophy of Software Design, Ch. 3: Strategic vs Tactical Programming.
Consequence: the file a maintainer finds first when asking "how is a rich-text field validated" is the one
that is not used, and it teaches the wrong shape — the prior audit recorded this trap for the validator
(`PKG-documents`), and the vocabulary copy it imports has the same problem. Nothing breaks today; the cost is
a wrong answer and a wrong edit during a schema change.
Remedy: delete `domains/documents/validator.ts` and `domains/documents/richtext.ts` (4 import lines go with
them), keeping `validation/validator.ts` as the only validator; the repo's own check for this is the
duplicate-symbol grep in `RFC-CLEANUP-001`.
Debt intent: **accidental**.

**[R6] Domain Model Distortion — the money value is persisted twice under two names in the same audit record (Suggestion)**
Symptom: `packages/verticals/src/commerce/order-projection.ts:130-131` writes both `amount: amountMinor` and
`amountMinor` into the same `commerce.order.created` record (`schemaVersion: 2`), and `:158` writes
`amount: transition.params.amount ?? amountMinor` into the payment receipt. `verticals/src/commerce/money.ts`
already provides `toMinorUnits`/`fromMinorUnits` (lines 28, 41) with an explicit exponent, but the projected
records bypass it and carry a bare `amount` whose meaning is only knowable by reading the producer —
`domains/.../capabilities.ts:759-760` and `:705` treat `context.checkoutAmount` as being in the same unit as
`snapshot.totalMinor`.
Source: Evans — Domain-Driven Design — Value Objects (Money should be defined by its attributes, not by a
mutable pair of numbers); Fowler — Refactoring — Primitive Obsession.
Consequence: two field names for one quantity per record type, and a currency exponent that a consumer must
carry separately to interpret either. The next change (a fee, a partial capture, a tax line) will update one
name and not the other, and no type error will say so — the evidence record is `Record<string, unknown>` at
the boundary.
Remedy: make the projection write one `money: { amountMinor, currency, minorUnitExponent }` object built by
`money.ts`, and read `amount` only from records already at `schemaVersion < 2` (a one-line version check).
Debt intent: **accidental** (legacy-compatibility pressure, no recorded decision to keep `amount`).

**[R4] Accidental Complexity — 19% of exports have no consumer outside their own file (Suggestion)**
Symptom: a symbol-reference pass over 3,238 exported declarations finds **628 with no reference outside the
declaring file** (19%), 299 files affected. The largest clusters are `domains/documents/ports.ts` (15),
`verticals/src/commerce/capabilities.ts` (13, including `createStripeCheckoutAdapter`, referenced only from
its test), `client/src/auth/admin-access.ts` (11) and `client/src/editor/lib/spec-utils.ts` (9). Caveat: the
scan cannot distinguish "dead" from "deliberately exported for tests or for a boundary type that is only used
structurally", and several entries are legitimate port/DTO surface.
Source: Fowler — Refactoring — Lazy Class · Speculative Generality; McConnell — Code Complete — information hiding.
Consequence: the public surface of every module is wider than its consumers, so "may I delete this" cannot be
answered by grep, and dead helpers survive refactors that were supposed to remove them. It is the same signal
the dead validator above produces, at repository scale.
Remedy: adopt a dead-export check (`knip` or `ts-prune`) in the existing `pnpm verify` chain, start it with
today's list as a baseline file, and require the list to shrink — no mass deletion in one commit.
Debt intent: **accidental**.

---

## Debt Summary

| Risk | Findings | Avg Priority | Classification | Intent |
|------|----------|-------------|----------------|--------|
| Cognitive Overload (R1) | 1 | 6.0 | Scheduled | accidental |
| Change Propagation (R2) | 1 | 6.0 | Scheduled | intentional |
| Knowledge Duplication (R3) | 1 | 4.0 | Scheduled | accidental |
| Accidental Complexity (R4) | 2 | 2.0 | Monitored | accidental |
| Dependency Disorder (R5) | 1 | 9.0 | Critical | accidental |
| Domain Model Distortion (R6) | 1 | 2.0 | Monitored | accidental |

Pain × Spread per finding: R5 = 3 × 3 = 9 · R2 = 2 × 3 = 6 · R1 = 2 × 3 = 6 · R3 = 2 × 2 = 4 ·
R4 (validator) = 2 × 1 = 2 · R4 (exports) = 1 × 2 = 2 · R6 = 1 × 2 = 2.

**Recommended focus:** Dependency Disorder first (priority 9) — it is the one finding that makes the other
five cheaper. Change Propagation and Cognitive Overload tie at 6 and share a cause (concentrated hubs), so
they are worth taking as one piece of work: the `createApp` split from `A-01` and the `shared/` narrowing
above are the same edit seen from two sides.

---

## What is new, and what is a re-verification

The repository already holds two registers that cover overlapping ground — the 190-finding
[repository audit](../2026-11-26/code-audit/README.md) and
[the package analysis](CODEBASE-ARCHITECTURE-ANALYSIS.md). This document does not restate them silently:

| Finding | Status |
|---|---|
| R5 — 27-unit runtime cycle, 663/820 imports bypass the domain surface | **New.** The package analysis records source-level cycles as explicitly *not analysed* (`§8 Not verified`); this pass measures them, separates value from type-only edges, and names three production mutual pairs. The same graph is read as boundary ownership in the [architecture audit](ARCHITECTURE-AUDIT.md). |
| R3 — the collab protocol owned twice (6 module pairs, 110 duplicated windows) | **New.** No document in `docs/` mentions the client/server collab duplication; `RFC-CLEANUP-001` covered three other duplicates and stopped there. |
| R1 — function-level size distribution (148 / 67 / 22) | **New measurement of known files.** `A-01`/`Q-01` measured file size; brace-matched counting puts `createApp` at 851 lines of a 931-line file (the package analysis recorded 992 lines for the same file with a different counting method — the two are not a change, they are two rulers). |
| R2 — 407 shared import sites, 45 for `getOrgId` | **New quantification of a known root cause** (the prior audit's "tenancy is convention"). |
| R4 — dead `documents/richtext.ts` + dead `documents/validator.ts` | **Known** (`PKG-documents.md:137-162` covers the validator trap); this pass adds the vocabulary copy it feeds and confirms both have zero importers. |
| R4 — 628 unreferenced exports | **New**, with the heuristic caveat stated. |
| R6 — `amount` + `amountMinor` in one record | **New.** |

Deliberately **not** re-reported here, because they are recorded and still open: the four hand-maintained
route tables in the edge worker (`WRK-05`), the dev-grade deploy posture (`ANALYSIS-DEV-ONLY-SHORTCUTS.md`),
the literal secret fallbacks (`F1`/`F2` in the same document), the `createApp` concentration as a file-level
finding (`A-01`), and the missing CI workflow. No `.github/` directory exists in this tree, and the root
`vitest.config.ts:7` includes only `packages/**/*.test.ts` — there are 308 such files and zero `.test.tsx`, so
the client's tests are not silently skipped; they are `.test.ts` by convention. Only `server` and `cli` expose a
package-level `test` script, but the root `pnpm test` runs the whole workspace, which corrects the stronger
form of the prior "no package test gate" claim.

---

## Measurements

| Measure | Value |
|---|---|
| Tracked TS/TSX sources (`packages/**`) | 1,291 |
| Server domains | 26 |
| Function blocks scanned | 2,438 |
| Functions > 50 / > 100 / > 200 lines | 148 / 67 / 22 |
| Cross-unit imports / of which bypass `index.ts`\|`ports.ts` | 820 / 663 (81%) |
| Import statements into `server/shared` | 407 (`domain-error` 111, `respond` 56, `org` 45) |
| File-level SCCs, including type-only edges | 11 |
| File-level SCCs, value-only edges | 1 (client editor, 4 files) |
| Unit-level SCC, value-only edges | 1 (27 units) |
| Duplicated 12-line windows, client↔server collab | 110 automerge · 29 tiptap · 18 presence · 17 doc-handle · 10 ws (a 20-window `richtext.ts` pair is the dead copy in R4, not live) |
| Exports with no external reference | 628 of 3,238 (19%) |

---

## Reproducing

```powershell
# import graph, SCCs, fan-in/fan-out (value-only and type-only separated)
node <temp>\debt-cycles2.mjs C:\Workspace\noname

# cross-unit edges and how many bypass the public surface
node <temp>\debt-edges.mjs C:\Workspace\noname

# duplication (12-line windows), function sizes, unreferenced exports
node <temp>\debt-dup.mjs C:\Workspace\noname
node <temp>\debt-funcs.mjs C:\Workspace\noname
node <temp>\debt-dead.mjs C:\Workspace\noname

# the two spot checks the report leans on
git grep -n 'richtext"' -- packages/server/src          # no importer of documents/richtext.ts
git diff --no-index --stat packages/client/src/editor/collab/presence.ts packages/server/src/domains/collab/presence.ts
```

The five analysers are throwaway scripts held **outside** the repository, so nothing in the tree changed to
produce this document. Re-deriving them is short and each is deliberately dumb: (1) walk
`packages/**/*.{ts,tsx}`, strip comments, match `import|export … from '…'`, resolve relative specifiers
against `.ts`/`.tsx`/`index.*`, and mark an edge type-only when every specifier is `type`-prefixed;
(2) Tarjan SCC over the value-only graph, then again over a graph whose nodes are the unit
(`server:domains/<x>`, `server:shared`, `pkg:<name>`); (3) 12 consecutive comment-stripped,
whitespace-normalised lines hashed per file, pairs reported when the same hash appears in two files;
(4) function length by brace matching from each `function`/`const x = (` declaration; (5) `export`
declarations whose identifier appears zero times in every other file. Any of these is ~30 lines; the numbers,
not the scripts, are the claim.

---

## Not verified

- **Runtime behaviour.** The workspace test suite was started (`pnpm test`) and had not finished when this
  document was filed, so no pass/fail count is claimed here; no build, load test or security probe was run.
  The import graph is static; a cycle proved here is proven for module loading, not for a specific request path.
- **Dead exports.** The 628 figure is a name-reference scan. It over-counts boundary types that are consumed
  structurally and under-counts symbols referenced only through a string.
- **Duplication intent.** 12-line windows cannot tell a deliberate protocol mirror (a client must not import a
  server domain today) from an accident. The collab finding was verified by reading both copies; the seeding
  profile pair (27 windows) was not, and is therefore not a finding.
- **Whether the cycle is exploited.** Nothing shows that a specific incident was caused by the 27-unit SCC;
  the claim is about change and extraction cost, not about a current failure.
- **Production exposure.** No deployment state was inspected. Severity here follows the code and its
  maintenance burden, not a live-traffic estimate.
