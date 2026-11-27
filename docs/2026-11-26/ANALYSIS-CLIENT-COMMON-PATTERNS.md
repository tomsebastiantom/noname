# ANALYSIS — the recurring client smells, one root cause per class, and the fix that removes the class

**Date:** 2026-11-26 **Scope:** `packages/client/src` — 291 non-test sources scanned
**Status:** analysis only. No source file touched. Companion: [ANALYSIS-APP-PAGE-LOADER.md](ANALYSIS-APP-PAGE-LOADER.md) (the loader is class C1+C3, treated in depth there).

---

## 1. Verdict

The client is **not** a mess. It already has four working seams:

| Seam | File | What it owns |
|---|---|---|
| HTTP | [lib/api.ts](../../packages/client/src/lib/api.ts) | auth headers, `ok`, 401→login, 409→conflict, `{data}` unwrap, error copy |
| Mutation | [core/use-catalog-submit.ts](../../packages/client/src/core/use-catalog-submit.ts) | `pending` / `error` / `success` / `reset`, 23 call sites |
| Read state | catalog actions → json-render `$state` → `useStateValue` | 27 components read it; [forms-admin.ts:6](../../packages/client/src/core/actions/forms-admin.ts#L6) even states the rule: *"the panel's only way to the API (no `fetch` in a catalog component)"* |
| Permissions | [auth/admin-access.ts:84](../../packages/client/src/auth/admin-access.ts#L84) `useAdminRouteAccess` | 22 call sites, one `null`/`false` convention |

The recurring smell is one shape, repeated five times:

> **A feature needs one capability the shared seam does not have, so it re-implements the whole seam beside it.**

That is the root cause. The fix is therefore not "refactor 40 files" — it is **add the missing capability to the shared layer once (P1–P5), then the affected files collapse mechanically**, and add one test so the next feature cannot repeat the bypass.

Measured: 5 classes, **~40 files affected**, but only **5 new/changed shared modules**. Everything else is deletion.

---

## 2. The five classes

| # | Class | Evidence (counted) | Root cause | Holistic fix | Benchmark |
|---|---|---|---|---|---|
| **C1** | **Network bypass** | `lib/api.ts` has **no timeout** (0 `AbortController` in the whole client). So 4 sites re-implement it: `fetchWithTimeout` at [loader:50,237,362](../../packages/client/src/platform/use-app-page-loader.ts#L50), [prefetch:40](../../packages/client/src/platform/admin-panel-prefetch.ts#L40). 3 bare `fetch(` remain ([forms-api.ts:23](../../packages/client/src/core/forms-api.ts#L23), [main.tsx:36](../../packages/client/src/main.tsx#L36), inside api.ts). Result: **4 different 401 policies** (redirect+throw / redirect / silent `null` / no handling) and 2 fetches with **no `res.ok` check**. 45 hand-written `"Content-Type": "application/json"` literals across 21 files | the one wrapper everyone is told to use cannot time out, so anyone who needs a timeout writes a wrapper | `apiFetch` gains `timeoutMs` + `json` + `on401: "redirect" \| "throw" \| "null"`; delete every other fetch | `ky`/`ofetch` + typed `ApiError` (the `ApiAuthError` class already exists — promote it from string-match to `status`) |
| **C2** | **Draft-state sprawl** | `useCatalogSubmit` owns *submit*; **nothing owns the draft**. Forms hold field-per-`useState`: **85 `useState` across the 12 profiled forms** — 16 in [AuthSettingsForm:74-89](../../packages/client/src/admin/components/auth-settings/AuthSettingsForm.tsx#L74-L89), 15 in [AudiencesAdmin:155-169](../../packages/client/src/admin/components/audiences/AudiencesAdmin.tsx#L155-L169), 11 in LoginForm, 10 in ScopeAdmin, 8 in AgentsAdmin, 7 in LayoutEntryAdmin … `isDirty` exists in **0 of 12** forms → Save always enabled, no discard. Success feedback is **dead in 4 forms** | no baseline-vs-current primitive, so each field is its own state cell and "did anything change?" is unanswerable | `useDraft<T>(initial)` → `{values, patch, isDirty, reset, hydrate}`; forms keep `useCatalogSubmit` for submit | react-hook-form `formState` (`isDirty`/`isSubmitting`/`reset`) + TanStack `useMutation` |
| **C3** | **Auth-gate copies** | **22** gate sites, of which 19 navigate: `href` 14 / `assign` 3 / `replace` 2 — plus a "clear the session first" step that only some of them remember. **10** `fetchAuthSessionStatus()` call sites with 4 different failure behaviours. `isLoggedIn()` is presence-only ([session.ts:117-120](../../packages/client/src/auth/session.ts#L117-L120)) — an expired token passes the gate, then the API 401s | the gate is a decision *inside* each caller instead of a value the route produces | pure `resolveGate(route, session)` → `allow \| login \| mfa \| leave-edit \| deny`, one `performGate` (always `replace`, keeps return URL **and hash**), one single-flight session read | React Router `loader` + `redirect()`: the decision returns a destination, one navigator applies it |
| **C4** | **Derivation copies (editor)** | Selection has **one** owner, but the *derived view* is rebuilt in 4 files (`PropsPanel:196`, `EditorCanvas:316`, `LayerTreePanel:230`, `use-element-mutations:62`), "is this a pending block?" has **3** subtly different definitions, plus 2 duplicated pure helpers (`isDescendantOf` private in LayerTreePanel, `listSlotContainerIds` in drop-utils) | the hook returns raw stores, so every consumer invents the same join | pure `resolveSelection(structureSpec, previewSpec, pending, id)` in spec-utils + thin `useEditorSelection`; delete `componentType` from `EditSelection` (it is the reason 4 files re-check it) | tldraw / Excalidraw / ProseMirror: selection is **derived** from doc state, and delete/reorder clamp it transactionally |
| **C5** | **Action-layer load boilerplate** | **30** copies of `setState(loading,true) → try → catch(setState error) → finally(false)` across **17 of 21** files in `core/actions/` (2,491 lines, no shared helper) | the action signature `(params, setState)` makes every handler restate its own lifecycle | one `loadInto(state, fetcher)` combinator (~20 lines) inside `core/actions/` | Redux Toolkit `createAsyncThunk` `pending/fulfilled/rejected`; TanStack `useQuery` status machine |

**What is *not* a problem** (checked so it does not get "fixed"): the big pure-logic modules — `spec-utils.ts` 511, `field-controls.tsx` 486, `drop-utils.ts` 335, `automerge-spec.ts` 307 — carry **zero** `useState` and are fine. File length alone is not the signal; **`useState` count × line count** is. `FormsAdmin.tsx` (845) is already internally split into List/Editor/Submissions; `AudiencesAdmin.tsx` (914) is not — and that difference, not the line count, is the smell.

---

## 3. What the duplication has already cost (verified defects, fix as part of the class)

| # | Defect | Where | Why it happened |
|---|---|---|---|
| **D1** | **False success on password reset.** `runAction` swallows errors (no rethrow), so `setInfo("reset link sent")` runs after a failure; same for "password updated" + a URL rewrite | [LoginForm.tsx:112-122,137,156-162](../../packages/client/src/core/components/LoginForm.tsx#L112-L122) | hand-rolled error handling beside `useCatalogSubmit` (class C2) |
| **D2** | **Timezone silently never saved.** Form sends `timezone`, action destructures only `channels`/`categories`; the reload then reverts the select | [prefs:210](../../packages/client/src/core/components/AccountNotificationPrefsForm.tsx#L210) vs [notifications.ts:76-80](../../packages/client/src/core/actions/notifications.ts#L76-L80) | no shared contract between draft and action (C2) |
| **D3** | **Same-parent layer reorder is off by one.** `childrenIndexBeforeRemove` is called *after* `elementId` was filtered out of the same array, so `indexOf` is always `-1` and the compensation is dead code | [spec-utils.ts:209,216,229-232](../../packages/client/src/editor/lib/spec-utils.ts#L209) | pure helper duplicated instead of owned (C4) |
| **D4** | **Collab `change` listener never unsubscribed.** `handle.on("change")` at :205 has no `off`, while the same file's helper at :39-47 shows the correct pattern; reconnects attach another listener to the page-cached handle | [use-layout-collab.ts:205,254-262](../../packages/client/src/editor/collab/use-layout-collab.ts#L205) | lifecycle knowledge spread across two idioms (C4) |
| **D5** | **401 drops the URL hash**, and every 401 pushes a history entry (Back re-triggers the gate) | [session.ts:66-67](../../packages/client/src/auth/session.ts#L66-L67) | 19 hand-built redirects across 3 mechanisms (C3) |
| **D6** | **"Exit preview" navigates even when the POST failed** (no `ok` check, no `catch` → unhandled rejection, `finally` redirects anyway) | [main.tsx:34-39](../../packages/client/src/main.tsx#L34-L39) | bare fetch beside the wrapper (C1) |

---

## 4. The plan: 5 primitives, then mechanical migration

| Phase | Work | Kills | Gate |
|---|---|---|---|
| **1** | `P1` — timeout + `json` + `on401` in `lib/api.ts`; convert the 4 timeout call sites and 2 bare fetches | D6, C1; 401 policy becomes a declared argument | `pnpm --filter @noname/client typecheck` + architecture test (below) |
| **2** | `P5` — `loadInto(state, fetcher)`; convert the 30 action loads | C5 | action files shrink; `grep` count of the skeleton → 1 |
| **3** | `P3` — `resolveGate` + `performGate` + one session read; loader and editor consume it | D5, C3 | one `redirect=` producer; `isLoggedIn(` only in `auth/` |
| **4** | `P2` — `useDraft`; migrate the 12 forms (highest-value: AuthSettings, Audiences, Scope, LayoutEntry) | D1, D2, C2 | (a) `isDirty` available in every migrated form; (b) `useState` count in `*Form.tsx` drops by the field count; (c) no dead success alerts |
| **5** | `P4` — `resolveSelection` + `useEditorSelection`; fix D3/D4 in the same pass | D3, D4, C4 | one `getElement(` per derived-view concern |

**Do not merge phases 4 and 5** — they touch different seams and the editor has no unit-test net beyond `spec-utils` purity.

### The enforcement that makes it stay fixed

The architecture rule already exists as a comment in `forms-admin.ts:6`; that is why it drifted. The repo already has the right pattern for machine-checking invariants — [layout-catalogue.test.ts](../../packages/client/src/layout-catalogue.test.ts) asserts structural rules over the route table with no React. Mirror it:

```ts
// packages/client/src/client-architecture.test.ts   (vitest, node env, no DOM)
it("no fetch outside the http layer", …);        // allow: lib/api.ts, main.tsx preview-exit
it("no Content-Type literal outside lib/api.ts", …);
it("no window.location.href/assign outside auth/gate.ts", …);
it("isLoggedIn( only inside auth/", …);
it("no load-triple outside loadInto", …);        // setState(...,loading,true) count === 1
```

Each assertion is a file-content regex walk (same technique as the existing catalogue test). It is the difference between "we deduplicated once" and "it cannot come back".

**Re-run the evidence, don't trust the doc** — after each phase:

```powershell
# per-class metric, should fall to the target in the table
Select-String -Path (Get-ChildItem packages/client/src -Recurse -Include *.ts,*.tsx) `
  -Pattern 'fetchWithTimeout\(|"Content-Type": "application/json"|location\.(href|assign|replace)|isLoggedIn\('
```

| Metric | Today | Target |
|---|---|---|
| fetch implementations | 4 (+3 bare) | 1 |
| `Content-Type` literals | 45 | 0 (in `json:`) |
| gate/redirect sites | 22 | 1 decision + 1 navigator |
| action load trios | 30 | 1 |
| selection derivations | 4 | 1 |
| `useState` in the 12 profiled forms | 85 | ~20 (non-field state only) |

---

## 5. Ordering by payoff (if only some get done)

1. **P1** — smallest diff, removes the worst defect class, and every later phase depends on a fetch that can time out.
2. **P5** — 17 files, zero behaviour change, pure deletion (30 → 1).
3. **P2** — biggest user-visible payoff (dirty/save correctness, D1/D2) but touches 12 files; do it after the net exists.
4. **P3** — do it with the loader seam work (companion doc), not separately: they touch the same function.
5. **P4** — highest risk (no test net, CRDT interactions); pair with the two defect fixes D3/D4 which are one-liners by comparison.

## 6. Non-goals

- No router adoption, no TanStack Query, no state-machine rewrite: each would replace a working seam with a dependency and re-open every file. The seams exist; they are missing one capability each.
- No file-length rule: `spec-utils.ts` at 511 lines of pure functions is healthier than a 200-line grab-bag hook.
- No splitting `use-catalog-submit` (23 call sites), `spec-utils` (imported by all of editor), or `EditorLayout` (chrome only, deliberately spec-agnostic).
