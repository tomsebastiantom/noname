# RFC — PREVIEW-002: the picker and complete preview attribution

**Status:** **Implemented — S1–S3 (2026-11-26).** S4 is the manual staging script (needs a seeded tenant and a browser;
not executed here), and S5 stays gated. See §8 for the record.
**Date:** 2026-11-26
**Follows:** [RFC-PREVIEW-001](./RFC-PREVIEW-001-AUDIENCE-PREVIEW.md) §9 (the two follow-ups it recorded rather than
half-built)
**Companions:** [BUILD-STATUS](./BUILD-STATUS.md) · [PREVIEW-IMPLEMENTATION-PLAN](../2026-11-21/PREVIEW-IMPLEMENTATION-PLAN.md)
(content seam — **not** this RFC)

---

## 1. Scope — two gaps, not a redesign

RFC-PREVIEW-001 shipped server-side audience preview and recorded exactly two things it did not do. This RFC is the
plan to close them, in order, so each lands as a reviewable change.

| # | Gap | Consequence today |
|---|---|---|
| **F1** | No way to *start* a preview from the admin panel | Only operators who read the RFC know to type `?previewAudience=<key>`. The person looking at bindings cannot act on them. |
| **F2** | Only `page_view` is kept out of analytics | Clicks, add-to-carts and errors from a preview session are ingested untagged, so event-level funnels still count preview traffic. |

Everything else stays as RFC-PREVIEW-001 defined it: no new endpoint, no new permission, no impersonation, no
unpublished content.

## 2. What was verified before proposing the steps

Each row was read in source today; the steps depend on it.

| Finding | Evidence |
|---|---|
| The audiences panel already renders a header row per definition, with a Badge and an **Archive** button — a natural slot for a second action. | [`AudiencesAdmin.tsx:470-496`](../../packages/client/src/admin/components/audiences/AudiencesAdmin.tsx#L470-L496) |
| Panel labels are declared in **three** places, and the type system already couples them: the component's `Labels` type, the seeded label object, and the catalog props schema. | [`AudiencesAdmin.tsx:38-80`](../../packages/client/src/admin/components/audiences/AudiencesAdmin.tsx#L38-L80) · [`layout-defaults/src/labels.ts:582`](../../packages/layout-defaults/src/labels.ts#L582) · [`catalog/src/admin-components.ts`](../../packages/catalog/src/admin-components.ts) (`AudiencesAdmin.props`) |
| The panel is permission-gated by the `AudiencesAdmin` capability = `tenant:manage` — the same permission the preview endpoint enforces, so the button inherits the right audience. | [`auth/src/capabilities.ts:93`](../../packages/auth/src/capabilities.ts#L93) |
| The browser analytics payload is **only** `{ eventType, sessionId, meta }`; attribution dimensions are server-owned and not accepted from the client. | [`browser-sdk/src/modules/analytics.ts:38-46`](../../packages/browser-sdk/src/modules/analytics.ts#L38-L46) |
| `meta` passes through `stripClientAttribution`, which drops attribution-shaped keys (`audience*`, `binding*`, `decision*`, `pageKey`, `locale`, …) — **`preview` is not one of them**, so a tag survives ingestion with no server change. | [`analytics/browser-ingest.ts:3-45`](../../packages/server/src/domains/analytics/browser-ingest.ts#L3-L45) |
| Because any client can put `preview: true` in its own meta, the tag is **advisory**. It can exclude rows from a report; it must never authorize or bill. | same file — client meta is sanitized for attribution claims, not truthfulness |
| `pageView()` has **no** meta parameter, so tagging at the call site would need a public API change; tagging inside `track()` covers page view, clicks and every future event with one line. | [`browser-sdk/src/types.ts:79`](../../packages/browser-sdk/src/types.ts#L79) · [`modules/analytics.ts:84-88`](../../packages/browser-sdk/src/modules/analytics.ts#L84-L88) |

**What this changes about the obvious plan:** the picker does not need a new action or endpoint (F1 is a client
affordance over an existing contract), and F2 does not need a server change *today* (the tag is client-side and
already survives). That is why the steps below are small.

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | The picker is a **button in each audience's header row**, not a new panel, route or action | the row is where the binding already lives; zero new surface to permission and test |
| D2 | The button opens a **same-origin** `/?previewAudience=<key>` in a new tab, built by a pure helper | the admin already runs on the tenant host, so the origin is correct by construction — no slug lookup |
| D3 | Tag `preview` in the SDK's **`track()`**, so every event carries it; keep `page_view` suppression as-is | one place, covers events that do not exist yet; suppression and tagging answer different questions |
| D4 | The tag is **advisory** — reports may filter on it; nothing may authorize or bill on it | a client can forge it (verified above) |
| D5 | **No** new endpoint, permission, or server change for either gap | the contract from RFC-PREVIEW-001 is sufficient |
| D6 | Server-side default filtering is **S5, gated** — not part of shipping F1/F2 | filtering by default changes every existing report's numbers; that deserves its own trigger and test |

## 4. Build sequence

### S1 — SDK: one tag for every event (0.5–1 day)

**Files**
- `packages/browser-sdk/src/types.ts` — add `preview?: boolean` to `AnalyticsAttributionContext` (optional: existing
  callers and `clearObservabilityUser` keep compiling).
- `packages/browser-sdk/src/modules/analytics.ts` — the module's internal `AnalyticsContext` gains `preview?: boolean`;
  in `track()`, merge `...(ctx.preview ? { preview: true } : {})` into `meta` **before** user/trace meta.
- `packages/browser-sdk/src/modules/analytics.test.ts` — **new**. Mock `../core/transport`, build the module with
  `batchSize: 1`, call `track("click")` with `preview: true` and with it absent; assert the outgoing batch's
  `meta.preview` is `true` / absent. Also assert a caller-supplied `meta.preview: false` cannot un-tag a preview
  (the context wins).

**Acceptance**
- `pnpm --filter @noname/browser-sdk typecheck` and the new test pass.
- `pageView()` is tagged with no change to its signature (it goes through `track`).

**Do not:** add a `meta` parameter to `pageView`, or scatter `preview` at call sites.

**Gate:** S2 does not start until the SDK test asserts the tag on **two** event types (page view and a custom one).

---

### S2 — Client: put the server's preview state into the SDK context (0.5 day)

**Files**
- `packages/client/src/platform/browser-observability.ts` — `syncBrowserObservabilityContext` includes
  `preview: options.preview ?? false` in the `setContext` payload. Keep the existing `page_view` suppression and
  update its comment to say *why both* (suppression = no visitor page view; tag = every other event is
  identifiable).
- `packages/client/src/platform/use-app-page-loader.ts` — no signature change; it already passes
  `{ preview: Boolean(body?.data?.preview) }`. Verify `clearObservabilityUser` still compiles with the optional
  field.

**Acceptance**
- In a preview session, the next click event's `meta` contains `preview: true`; a normal session's does not.
  (Network tab inspection is sufficient; S4 formalizes it.)

**Do not:** derive `preview` from the URL in the SDK. The URL is the request; the server's `preview` field in the
response is the truth (a non-admin's request is rejected, and an ignored editor-lane request returns `null`).

**Gate:** the context field is `false` — not `undefined` — on every non-preview response, so a stale tag cannot leak
across a client-side navigation from a preview page to a normal one.

---

### S3 — The picker (1–1.5 days)

**Files, in this order (the typecheck fails until all three agree — that is the guard):**
1. `packages/client/src/admin/components/audiences/AudiencesAdmin.tsx` — add `previewStorefrontLabel: string` and
   `previewStorefrontHint: string` to `AudiencesLabels`; render an outline `Button` beside **Archive** in the
   definition header, for `status !== "archived"`, calling `window.open(previewStorefrontUrl(definition.key), "_blank", "noopener")`;
   render the hint as `title` so it explains the fallback ("no binding for a page renders the default").
2. `packages/layout-defaults/src/labels.ts` — add the two strings to `audiencesAdminLabels` (the file already holds
   `archiveLabel` at line 582; keep the wording in the same voice).
3. `packages/catalog/src/admin-components.ts` — add both keys to `AudiencesAdmin.props` (the zod schema). This is
   what makes the seeded spec and the component agree.
4. `packages/client/src/admin/components/audiences/preview-url.ts` — **new**, the only new logic:

   ```ts
   /** Same-origin storefront URL that previews one audience. Key shape is validated server-side; this only encodes. */
   export function previewStorefrontUrl(audienceKey: string): string {
     const url = new URL("/", window.location.origin);
     url.searchParams.set("previewAudience", audienceKey);
     return url.toString();
   }
   ```

5. `packages/client/src/admin/components/audiences/preview-url.test.ts` — **new**: encodes a normal key, encodes a key
   with `_`/`-` untouched, and never emits a second `previewAudience` when the input somehow contains a query.

**Acceptance**
- `pnpm typecheck` passes only when the label exists in all three places.
- As a `tenant:manage` admin: Audiences panel → an audience → "Preview storefront" opens a new tab whose banner names
  the audience and the rendered variant. Archived rows show no button.
- Unit tests cover the URL builder.

**Do not:** add a server route, an admin *action*, or persist the selection. The panel does not need to know which
audience was previewed last.

**Gate:** the built tab is a real preview — the banner appears and the layout is the bound variant. If the banner
says "no binding for this page", the binding is wrong and the picker did its job.

---

### S4 — End-to-end acceptance script (0.5 day)

Run in staging against a seeded tenant; record the result in the PR, not in a new doc.

1. Sign in as a tenant admin → Audiences → pick an audience with an **active** binding for `/` → **Preview
   storefront** → new tab shows that variant, banner names audience + variant, URL has `previewAudience`.
2. Click any interactive element → Analytics network payload for that event has `meta.preview: true`; the same click
   on the live site does not.
3. Remove the binding's page (or pick an audience bound only to another page) → preview renders **default** and the
   banner says so — no error, no blank page.
4. Open the same preview URL as a signed-out visitor in a private window → `403` and "Preview requires a tenant admin
   sign-in"; nothing renders as the audience.
5. As the admin, click **Exit preview** → banner disappears, URL param gone, subsequent events lose the tag.

**Gate:** all five, or the RFC stays open. A preview that silently renders default when a binding exists is a builder
bug, not a pass.

---

### S5 — Gated: make the filter the default (≈1 day, only on a trigger)

**Trigger (any one):** a report or dashboard is found counting preview rows; a tenant uses preview in production; or
preview volume becomes non-trivial in staging analytics.

**Shape:** analytics read queries exclude `meta.preview = true` by default, with an explicit include flag for internal
dashboards; then `page_view` suppression can be removed (one source of truth: tag + filter).

**Acceptance:** a seeded preview session is invisible to the default funnel and visible with the include flag; the
existing analytics tests pass unchanged when the flag is off.

**Do not** start this because it "feels cleaner". It changes historical numbers' comparability and is invisible until
someone reads a report.

## 5. Definition of done

- F1: an operator with `tenant:manage` previews any audience in **two clicks**, without knowing the parameter name.
- F2: every event emitted during a preview carries `meta.preview: true`; no event from a preview is indistinguishable
  from visitor traffic except `page_view`, which is absent by design.
- No new endpoint, permission or database change. `pnpm typecheck`, the new SDK and URL-builder tests, and the S4
  script pass.
- [BUILD-STATUS](./BUILD-STATUS.md) row for this RFC moves to **BUILT** with the test names as evidence, in the same
  commit as S3.

## 6. Risks

| Risk | Signal | Mitigation |
|---|---|---|
| The tag is treated as trusted | someone filters on it for billing/authorization | D4 is stated in code comments and in this RFC; it is telemetry |
| Label added in one of three places | typecheck fails | that is the intended guard — fix all three |
| Popup blocked | button does nothing | it is a direct click handler with `noopener`; no async before `window.open` |
| Preview of an archived audience | stale bindings still active | button hidden for `archived`; server fallback already renders default |
| Stale tag after leaving preview | a normal page's event has `preview: true` | S2 gate: context is explicitly `false` on non-preview responses |
| A report still counts previews | S5 trigger | recorded, not silently fixed |

## 7. Non-goals

- Impersonation ("preview as user") — PREVIEW-IMPLEMENTATION-PLAN P5 / a separate security decision.
- Unpublished content preview — PREVIEW-IMPLEMENTATION-PLAN P0.
- Locale or device overrides in the picker — separate axes with their own resolution rules.
- An analytics UI that displays the preview flag.
- Applying the same picker to platform-org panels.

---

## 8. Implementation record (2026-11-26)

**S1 — the tag (built).** `AnalyticsAttributionContext.preview?: boolean` (optional, so every existing caller
compiles), the SDK context stores an explicit `preview: false` on a normal page, and `track()` merges
`{ preview: true }` **after** the caller's meta — a caller-supplied `preview: false` cannot un-tag a preview session.
`pageView()` needs no signature change: it already goes through `track()`. Three tests cover tagging every event,
not tagging a normal session, and the caller-override case.

**S2 — the client (built).** `use-app-page-loader` passes the **server-confirmed** `preview` field (not the URL) into
`syncBrowserObservabilityContext`, which puts it in the SDK context. The editor lane and a rejected preview both return
`null`, so neither can tag a session. `page_view` suppression is retained alongside the tag: suppression answers "this
is not visitor traffic", the tag answers "every other event is identifiable".

**S3 — the picker (built).** One outline button per audience row, beside Archive, hidden for archived rows; it opens
the same-origin `/?previewAudience=<key>` via a pure `previewStorefrontUrl(key, origin)` helper (3 tests). Labels were
added in the three places the panel requires — the component's `Labels` type, the seeded label object, and the catalog
props schema — which is what makes the seeded spec and the component agree.

**S4 — the manual script.** Not executed here: it needs a seeded tenant and a real admin session. The five checks stay
as written; a preview that silently renders default when a binding exists is a builder bug, not a pass.

**S5 — gated.** Unchanged: default report filtering waits for a trigger.

**Found while building (recorded because it will bite again):** the client resolves `@noname/browser-sdk` through its
built **`dist/*.d.ts`**, so a type change in the SDK's `src` is invisible to the client's typecheck until
`pnpm --filter @noname/browser-sdk build` runs. The first typecheck failed exactly this way; the fix is a rebuild, and
`dist` is not tracked, so CI ordering must build the SDK before the client.

---

## Appendix — the one-line version

**Tag every event in `track()` (SDK), feed the server's `preview` field into the context (client), add one button per
audience row that opens a `previewAudience` URL (panel), prove it with five manual checks — and only then, on a
trigger, make reports exclude the tag by default.**
