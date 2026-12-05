> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Audit rubric, taxonomy, and document template

> **Status:** rules for this audit · **Date:** 2026-11-26
> Every document in this folder follows this file. If a finding cannot satisfy the evidence bar, it is
> recorded in that document's "Not verified" section instead of being asserted.

---

## 1. Scope of this audit

**In scope:** architecture patterns, code smells, DDD conformance in the server, and long-term
(10×–100×) scalability of **every** package in the pnpm workspace.

| Package | Path | Files / lines (non-test) |
|---|---|---|
| `@noname/server` | `packages/server` | 753 / 75,928 |
| `@noname/client` | `packages/client` | 313 / 33,179 |
| `@noname/eval` | `packages/eval` | 43 / 5,329 |
| `@noname/extensions` | `packages/extensions` | 18 / 3,271 |
| `@noname/verticals` | `packages/verticals` | 16 / 3,076 |
| `@noname/documents` | `packages/documents` | 24 / 2,919 |
| `@noname/catalog` | `packages/catalog` | 13 / 2,673 |
| `@noname/seeding` | `packages/seeding` | 10 / 2,409 |
| `@noname/workers` | `packages/workers` | 31 / 2,272 |
| `@noname/layout-defaults` | `packages/layout-defaults` | 3 / 2,065 |
| `@noname/auth` | `packages/auth` | 29 / 1,967 |
| `@noname/browser-sdk` | `packages/browser-sdk` | 17 / 1,612 |
| `@noname/cli` | `packages/cli` | 2 / 417 |
| `@noname/signing` | `packages/signing` | 5 / 321 |
| `@noname/shared` | `packages/shared` | 6 / 158 |
| `@noname/contracts` | `packages/contracts` | 3 / 127 |
| `@noname/fixtures` | `packages/fixtures` | 3 / 123 |

Counts are `git ls-files`-based, excluding `*.test.*`. The server is split into six area documents
(`PKG-server-*.md`) because 76k lines cannot be honestly audited in one file.

**Out of scope:** `apps/docs` (Docusaurus site, not runtime code), generated bundles, `node_modules`,
`dist/`, migration SQL bodies (schema *shape* is in scope; see `PKG-server-60-data.md`).

**Hard rule:** this audit changes **no source code**. Only files under
`docs/2026-11-26/code-audit/` are created or edited.

---

## 2. Severity scale

| Sev | Name | Test | Action |
|---|---|---|---|
| **S1** | Correctness / security / prevents scale | Exploitable, silently wrong, or a hard wall before ~10× current load | Fix before the next feature touches the area |
| **S2** | Will cause repeat defects | Has already produced ≥2 defects, or forces every new feature to copy a workaround | Fix in the current or next cycle |
| **S3** | Maintainability tax | Slows every change in the area, but is not producing defects on its own | Schedule; batch with S1/S2 work in the same files |
| **S4** | Style / consistency | Cosmetic or naming; no behavioural or cost consequence | Opportunistic |

Severity is about **consequence**, never about how ugly the code is. A 900-line file of pure
functions can be S4; a 40-line file that duplicates an auth check is S1.

Each finding also carries a **class** tag:

| Tag | Meaning |
|---|---|
| `AX` | Architecture (layering, boundaries, coupling, composition, lifecycle) |
| `DDD` | Domain-model conformance (context, aggregate, invariant, event, ubiquitous language) |
| `SM` | Code smell (Fowler catalogue, named in the finding) |
| `SEC` | Security boundary or trust assumption |
| `SCALE` | Load, cardinality, latency, cost growth |
| `OPS` | Operability: migrations, deploy, rollout, observability, failure modes |
| `DX` | Developer experience that changes defect rate (tests, types, docs, tooling) |

---

## 3. Evidence bar

A finding may be filed only if it has **all** of:

1. **Symptom** — what goes wrong, observable by a user, operator, or the next developer.
2. **Evidence** — at least one `path:line` citation with a short verbatim quote or a counted
   measurement (e.g. "37 call sites", produced by a command stated in the doc).
3. **Root cause** — the *mechanism* that produced the symptom. Not a restatement. "It is duplicated"
   is a symptom; "there is no shared primitive that can express timeout, so each site grows its own"
   is a root cause.
4. **Blast radius** — what else breaks or must change when this is fixed; and what breaks if it is not.
5. **Fix** — a target design concrete enough to implement without further design work, including the
   *shape* of the change (new module / moved responsibility / deleted abstraction), not "refactor".
6. **OSS precedent** — how at least one mature open-source system solves the same structural problem,
   at the level of *pattern*, never by inventing file paths in other repositories.

If any of these is missing, the item goes to **Not verified** with what would settle it.

### Counting rules

- Counts must state the command used, or be reproducible by the reader in one step.
- "Many" is not a count. Prefer `x of y` (e.g. "9 of 26 domains import another domain's adapter").
- Dynamic behaviour (runtime, load, provider) that was not exercised is labelled
  **`static-only`** in the finding.

---

## 4. Root-cause discipline (the point of the whole audit)

The output that matters is not the finding list — it is the **root-cause list**. Findings are
symptoms; one idiom usually produces dozens of them.

Rules:

- Every finding names exactly **one** root cause, phrased as a missing or malformed mechanism.
- Root causes that appear in more than one package are promoted to
  [`02-SYSTEMIC-ROOT-CAUSES.md`](02-SYSTEMIC-ROOT-CAUSES.md) and referenced by ID (`RC-1` …).
- A fix is only accepted as *holistic* if it removes the mechanism, not the instances. Deleting 40
  call sites by hand is not a fix; adding the one missing primitive and then deleting them is.
- "Rewrite it" is not a fix. Neither is adding a framework, unless the finding states what the
  framework's *invariant* is and which current code it deletes.

---

## 5. The smell catalog used (so findings are comparable)

Use these names; do not invent synonyms. Architecture smells first (they cause the code smells).

**Architecture smells** — God module / big ball of mud · Scattered shotgun surgery · Divergent change ·
Cyclic dependency · Lasagna (pass-through layers) · Loose layering (layer bypass) · Service locator /
static global state · Hidden temporal coupling · Feature envy across modules · Leaky abstraction ·
Ambiguous ownership (two writers for one truth) · Duplicated source of truth · Inappropriate intimacy
(module reaching into another's data) · Configuration sprawl · Framework on top of framework ·
Unbounded fan-in (hub module) · Unbounded fan-out (god orchestrator).

**Domain-model smells** — Anemic aggregate (data + setters, invariants elsewhere) · Repository returning
rows instead of aggregates · Invariant enforced in the adapter · Transaction script hiding in a
"service" · Primitive obsession (bare `string` ids/statuses) · Boolean-blindness (flag parameters) ·
Missing value object · Entity identity leak across contexts · Shared kernel by accident (two contexts
sharing a table) · Event modeled as a notification after the fact · Ubiquitous-language drift (same
concept, three names) · Context boundary violated by direct table/HTTP knowledge.

**Code smells** — Long function · Long parameter list · Large class · Data clumps · Duplicated code ·
Long `switch`/`if` chain on a type tag · Speculative generality · Dead code · Comments as deodorant ·
Magic numbers/strings · Temporal coupling · Error swallowing · Null/undefined obsession (`!`,
`as`, `any`) · Inconsistent error taxonomy · Hidden I/O in a pure-looking function · Test-only
production seams.

---

## 6. Document template (copy exactly)

```markdown
# <package> — audit

> **Scope:** <n> non-test files, <n> lines. **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for
<responsibility, public surface, who imports it, what it must never do>

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `PKG-01` | S2 | AX | Duplicated source of truth | `path:12` | RC-3 |

## 3. Findings in detail

### `PKG-01` — <one-line title>
- **Symptom:**
- **Evidence:** `path:line` — "<quote>"; count: <n> of <m>
- **Root cause:** RC-<n> — <mechanism> *(or a package-local root cause, stated once and reused)*
- **Impact now:**
- **Impact at 10×:**
- **Fix:** <target design; what is created, moved, deleted; the invariant that makes the class
  impossible afterwards>
- **OSS precedent:** <project> — <pattern>, and why it transfers here
- **Effort / risk:** <S/M/L> / <low|med|high>; **Depends on:** <IDs>
- **Do not:** <the tempting wrong fix>

## 4. What is already right (protect it)
<seams, invariants and tests that must not be broken by the remediation>

## 5. Enforcement (make it stay fixed)
<the specific test / lint rule / CI check that fails if the smell returns, with the file to put it in>

## 6. Not verified
<claims that looked true but were not proven, and the one-step check that would settle them>
```

---

## 7. Link conventions

- This folder is `docs/2026-11-26/code-audit/`. From a file directly in it, the repository root is
  `../../../`, so code links are `../../../packages/server/src/bootstrap.ts:114`.
- Use `:line` or `:line-line` on source links so the reader lands on the evidence.
- Sibling documents: `[02-SYSTEMIC-ROOT-CAUSES.md](02-SYSTEMIC-ROOT-CAUSES.md)`.
- Never link to `dist/`, `node_modules/`, or a path that does not exist in this checkout.

---

## 8. OSS references — how to cite

Cite **patterns**, not line numbers in other repositories. A good citation names the project, the
structure, and the invariant it buys:

> Medusa v2 organizes each commerce capability as a *module* with an explicit `service` boundary and
> cross-module work through *workflows* (composition) rather than module-to-module imports — the
> invariant is "no module imports another module's implementation".

A bad citation is a URL or path you have not verified. When you are not certain a project does
something, say what the project does **that you are sure of**, or drop the citation.
