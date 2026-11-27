# ANALYSIS — `use-app-page-loader.ts`: is the pattern right, and what can be split safely?

**Date:** 2026-11-26
**Subject:** `packages/client/src/platform/use-app-page-loader.ts` (419 lines, 384 non-blank)
**Status:** analysis only — **no source file has been changed**. A proposed change set is in §4; it is
mechanical and behaviour-preserving. Nothing is applied until you pick a set in §8.

---

## 1. Verdict first

**The pattern is right. The shape is not.**

- The file is **not** the biggest thing in the client: it is 8th of 291 non-test sources, and two admin
  screens are about twice its size (913 and 844 lines). So "too big" is not the real diagnosis.
- The code is also **not wrong**: it has a request-sequence stale guard, one owner per piece of state, an
  explicit `renderAs` discriminant and a single error surface. Those are the right instincts and should be
  kept exactly as they are.
- What is wrong is that **five unrelated concerns share one 245-line `useCallback` closure** (lines 138–382),
  with no seam between them. Every cross-cutting feature added since — audience preview
  (`RFC-PREVIEW-001`), preview-environment sessions, the MFA enrollment gate, soft admin navigation, and
  rendered-experience attribution — was threaded into that same closure instead of being put behind an
  interface. That is the root cause of the size, and it is why the file is hard to reason about: not line
  count, but **fan-out inside one closure**.

Verdict in one line: keep the loader, add seams; do not rewrite it into a state machine.

---

## 2. What the file actually contains

| # | Region | Lines | Concern | Pure? |
|---|---|---|---|---|
| 1 | Contract re-export | 34–41 | `EdgeSchemaResponse` passthrough | yes |
| 2 | `fetchTenantCatalogManifest` | 43–61 | catalog manifest fetch, swallows errors → `null` | no (network) |
| 3 | `redirectTo` / `previewAudienceFromLocation` | 63–78 | hard navigation; URL parsing | no |
| 4 | Types | 80–109 | `AppRouteInput`, `AppPageLoader`, `LayoutRenderAs` | yes |
| 5 | State + refs | 112–136 | 15 `useState`, 4 `useRef`, 1 `useTransition` | — |
| 6 | **Session gating** | 142–193 | hydrate token, observability init, missing-slug error, login redirect, session-status fetch, draft-mode gate, MFA gate, auth-error handling | no |
| 7 | **Navigation state** | 195–208 | soft-admin-nav decision, cached-panel seeding, `loading` vs `navigating` | no |
| 8 | **Request construction** | 210–254 | manifest dedupe by fingerprint, schema query params, preview-audience param, `x-session-id`, 401 → login, 403 → preview message | partially |
| 9 | **Response application** | 256–334 | `renderAs` three-way branch: `editor` / `panel` / `standalone`, shell validation, admin shell cache, panel prefetch cache | no |
| 10 | **Attribution** | 336–372 | observability context, `experience.rendered` beacon inside `requestAnimationFrame` | no |
| 11 | Epoch/refresh plumbing | 384–398 | editor chunk warm-up, flag-layout-refresh subscription, `reloadPage` | — |
| 12 | Return | 400–418 | the public `AppPageLoader` object | yes |

Concerns 6–10 are five features; only #6 has *any* internal structure (the `try/catch`), and even it is
interleaved with `redirectTo` calls that mutate hook state.

### Duplication inside the branch (the concrete smell)

| Duplicate | Sites | Identical? |
|---|---|---|
| `if (!shellTree \|\| !shellRef) throw new Error("<kind> missing …")` | 280–283, 296–299 | same logic, two messages |
| `adminShellCacheRef.current = null; clearAdminPanelCache(); setComposeMode("full"); setAdminBaseShellProps(null); setAdminPanelSpec(null);` | 285–289, 325–330 | **verbatim**, same order |
| manual `setLoading(false); setNavigating(false); window.location.replace(...)` | 166–169 vs `redirectTo` at 63–71 | differs only by `replace` vs `href` |

---

## 3. The invariants a refactor must not break

These are the real constraints. They are why "just split it into smaller functions" done carelessly would
break the page.

1. **`loadPage` identity is a contract.** `main.tsx:69`
   (`useEffect(() => { void loadPage(); }, [loadPage])`) refetches whenever the callback identity changes.
   `reloadPage` exists *only* to keep that identity stable (comment at lines 396–397). Consequence: **no new
   `useCallback`/`useMemo`/hook may be added to the `loadPage` dependency chain** — including a helper that
   is recreated per render. Extraction must therefore produce **module-level plain functions**, not hooks.
   The current dependency array `[storeSlug, template, adminRoute, editMode, platformRoute, pathname]`
   (line 382) must stay byte-identical.
2. **Stale guards after every `await`.** `isStale()` is checked at 258 (after `Promise.all`), 267 (after
   `loadCatalogs`) and in `catch`/`finally` (374, 377). A slower earlier load must never apply its result
   over a newer one. Any extracted helper must not perform state writes across an `await` without the
   caller checking `isStale()` first.
3. **Setter order, including the transition boundary.** The `panel` branch applies its state **inside**
   `startPanelTransition` (315–323) while `editor` (278–293) and `standalone` (324–334) apply outside it,
   and `setPreview` / `setPreviewMode` (262–263) are applied for *all* branches *before* the branch runs.
   This ordering is load-bearing for React's batching. Any helper must be called at exactly the same point
   in the sequence.
4. **Throw timing vs already-applied state.** `setPreview`, `setPreviewMode`, `setLayoutTemplateName`,
   `setPageContentRef`, `setLayoutRenderAs` (262–276) run *before* `assertAdminPanelSpec(tree)` (301) or
   the shell-missing throw (281). So today, a failed panel load leaves the preview banner and render mode
   already applied. A "compute a plan, then apply it" refactor would **change** that on the error path. This
   is the single most tempting refactor and the one I recommend deferring (§5, R3).
5. **`contentRef` is the "we have content" proxy.** It is written per branch (293, 321, 333) and read at 159
   and 203 to decide soft-nav vs full loading. It is deliberately *not* reset on error.
6. **Error text is part of the product.** `HTTP ${status}` vs `"Preview requires a tenant admin sign-in"`
   (247–251) and `"No layout spec returned"` (261) are shown verbatim in the UI (`main.tsx:89`).

---

## 4. Safe change set (mechanical, no behaviour change)

Each item below is a pure move/dedupe. No setter changes order, no `await` moves across a guard, no
dependency array changes, no public export changes.

| ID | Change | Lines out of hook | New file | Risk | Why safe |
|---|---|---|---|---|---|
| **S1** | `requireShellSpec(data, kind)` — one helper for the two shell-presence throws (280–283, 296–299), keeping both messages | ~8 | none | very low | text preserved; throw site unchanged |
| **S2** | `resetFullCompose()` — the verbatim 5-statement reset at 285–289 and 325–330 | ~10 | none | very low | identical statements, identical order, same position in branch |
| **S3** | Move session gating (142–193, minus the no-slug check at 146–151) to `page-session-gate.ts` as `runSessionGate(input): "continue" \| "stop"` | ~52 | ~90 | low | impure already; inputs are exactly the values in scope; `catch`-and-continue path preserved |
| **S4** | Move attribution (336–372) to `page-attribution.ts` as `tagResolvedPage(data, sessionId, editMode)` | ~37 | ~70 | low | both side effects keep their current fire-and-forget semantics |
| **S5** | Move schema-query construction (222–231) to `schema-query.ts` as a pure `schemaQuery({pathname, template, platformRoute, editMode, previewAudience})` returning `URLSearchParams`, + one unit test | ~10 | ~35 + test | very low | pure string building; test pins the preview/edit/platform rules |

Projected result: **~419 → ~250 lines** in the hook, three new focused modules, one new test. The hook keeps
state ownership, the stale guard, and the `renderAs` branching — i.e. it becomes an orchestrator, which is
the role its name already claims.

What S1–S5 deliberately do **not** touch: the three-way branch bodies, the request/response pipeline
boundary, `contentRef`, `adminShellCacheRef`, `catalogHashRef`, the `useCallback` dependency array, and the
exported API surface (`AppRouteInput`, `AppPageLoader`, `LayoutRenderAs`, `AdminShellProps`,
`EdgeSchemaResponse` re-export). Nothing outside the file imports anything but `useAppPageLoader`
(verified: only `main.tsx:8`), so the public surface is trivially preserved.

### Verification for any applied subset

| Gate | Command | Expected |
|---|---|---|
| types | `pnpm --filter @noname/client typecheck` | clean (baseline verified clean on 2026-11-26) |
| lint/format | `pnpm --filter @noname/client lint` and `pnpm biome format packages/client/src/platform` | clean |
| unit | `pnpm vitest run packages/client/src/platform` | 1 existing file + new `schema-query.test.ts` green |
| behaviour | `git diff --stat` scoped to `packages/client/src/platform`, then a browser pass: storefront, `/admin`, `?edit=true`, `?previewAudience=` | identical rendering; no refetch loop (the console/network panel would show repeated `/api/edge/schema` calls if the identity contract broke) |

Note: there is **no unit test covering this hook today** — that is the honest reason to keep the change set
mechanical. The browser pass is not optional for S3/S4 because those two touch gating and side effects.

---

## 5. Deferred — needs a behaviour decision, not a refactor

| ID | Idea | Why not now |
|---|---|---|
| **R1** | Convert the loader to `useReducer` / state machine | Would centralise the 15 setters, but rewrites the transition batching (invariant 3) and the stale-guard placement (2). Large blast radius, no test net. |
| **R2** | Split into `usePageSession()` + `usePageSchema()` | Two hooks mean two identities in `main.tsx`'s effect (invariant 1) and a coordination problem for `loading`/`navigating`. Only worth it with an integration test first. |
| **R3** | Compute a pure `PageRenderPlan`, then apply it | Cleanest end state, but changes error-path state application (invariant 4). Needs a product call: should a failed panel load leave the preview banner up? |
| **R4** | Unify the `editor` and `panel` branches | They look similar but differ materially: transition wrapping, panel caching, `setSpec(null)` vs `setSpec(tree)`, `setEditorShellSpec(shellTree)` vs `null`. Merging invites a regression in exactly the code path nobody looks at. |

---

## 6. Things that are *not* refactors (observed while reading — leave alone unless you want a fix)

Listed so they are not mistaken for refactor targets. Each needs a behaviour decision.

1. **403 message can be wrong on platform routes** (lines 229–231 vs 247–251). The query param is only set
   for `!editMode && !platformRoute`, but the error message tests `previewAudience` alone. So
   `/admin?previewAudience=x` that 403s for an unrelated reason would be reported as *"Preview requires a
   tenant admin sign-in"*. Cosmetic, misleading.
2. **No `isStale()` check after the session-status `await`** (163). A slow session check that resolves after
   a newer `loadPage` started can still navigate (redirect/MFA). Redirects are idempotent-ish, so it rarely
   bites, but it is the one `await` in the closure without a guard.
3. **`preview` is both state and a local `const`** (127 vs 339) — the local boolean shadows nothing but reads
   confusingly next to `previewMode`. Naming only; no bug.
4. **Two preview sources of truth** — `preview` (audience override) and `previewMode` (preview environment) —
   are combined only when calling observability (339). `main.tsx` renders two separate banners from them.
   That is correct today; a future "preview" feature will have to remember there are two.
5. **`contentRef` is never cleared** — so after any successful load, every later load in that mount is
   treated as soft navigation. Intentional, but it means the full-page `Loading…` state is a once-per-mount
   experience; worth knowing before "fixing" it.

---

## 7. Root cause, stated plainly

`loadPage` accreted one concern per RFC. Each new concern (`previewAudience`, `previewMode`, `requireMfaForAdmin`,
`sessionCanDraft`, soft nav, attribution) was implemented *inside* the existing closure because the closure
already had the data. The file has no seam where a new concern could be added without touching the middle of
an `async` function with four `await`s and a stale-guard discipline. So the cost is not 419 lines — it is that
**the next feature will also be threaded through the same place**. S1–S5 create the first two seams
(session, attribution) at the points where features have been added, so the next one has somewhere to go.

---

## 8. Decision

| Option | Scope | Files touched | Recommendation |
|---|---|---|---|
| **A** | S1 + S2 only | the hook file only | safest; removes duplicate, no new files; ~20 lines lighter — **do this if you want zero new surface** |
| **B** | S1–S5 | hook + 3 new modules + 1 test | **recommended**; hook becomes an orchestrator; first real test of the query rules |
| **C** | B + fix §6.1 and §6.2 | as B + 2 small behaviour changes | only with a browser pass; these change what the user sees on error |

Nothing in this document has been applied. Pick A, B, or C (or a subset) and the work is done in one pass
with the gates in §4 run before and after.
