# Preview view context and review links — D1 + D2

**Date:** 2026-12-05 · **Lane:** L6 `preview-toolbar` · **Base:** `675702f1` · **Branch:** `lane/L6`
**Workstreams:** D1 (preview toolbar selectors), D2 (share link + approval), D5 (staging checklist)
**Companions:** [RFC-PREVIEW-002](../2026-11-26/RFC-PREVIEW-002-PICKER-AND-ATTRIBUTION.md) ·
[PREVIEW-IMPLEMENTATION-PLAN](../2026-11-21/PREVIEW-IMPLEMENTATION-PLAN.md) · [REVIEW-LINK-OPTIONS](../2026-11-21/REVIEW-LINK-OPTIONS.md) ·
[LANE-PLAN](../2026-12-04/LANE-PLAN.md)

---

## 1. Root cause — one defect, three symptoms

**Mechanism.** The preview axes were *request parameters*, not state. `domains/edge/http/api.ts` read
`?previewAudience=` and `?locale=` per request; the snapshot id existed only in the body of
`POST /api/preview/sessions`; `use-app-page-loader.ts` forwarded `previewAudience` only when `!editMode`
(`packages/client/src/platform/use-app-page-loader.ts:262-265`). So:

1. any internal link — which carries no query string — dropped the audience and the locale, and the reviewer
   who clicked through a preview stopped previewing;
2. the visual editor could never preview an audience, because the client deliberately never forwarded the
   parameter in edit mode (the audience preview is ignored in the service too: `edge/service.ts:381`
   `options.preview && !options.edit`);
3. the three axes could not be expressed together ("live, in French, as VIP"), and nothing tied a preview
   to the snapshot it was approved against.

**Why it existed.** Preview was built as *a request* ("this URL is being previewed") rather than *a context*
("this browser is previewing as X"). That reading was correct for a one-off QA parameter and wrong for a
product surface; the URL is the weakest place to keep state that has to survive navigation.

**Why this shape fixes it.** The signed cookie already existed and already carried the org and the
snapshot. Making it carry the whole **view context** (`environment`, `snapshotId`, `audienceKey`, `locale`)
gives one source of truth that survives internal links, the editor, the preview tab and a reviewer's link —
and the URL goes back to being a request. This is the repo's own recorded primitive:
REVIEW-LINK-OPTIONS §11.1 `ViewContext`, and §11.2's "four entry points, one resolver".

## 2. What shipped

| Piece | Where |
|---|---|
| Session payload = view context; legacy tokens (no new fields) still verify as `preview` | `domains/preview/token.ts` |
| One precedence rule (explicit query > session; `tenant:manage` re-checked per request; live drops the snapshot) | `domains/preview/view-context.ts` |
| Mint accepts the whole context; audience axis requires `tenant:manage`; locale/snapshot validated | `domains/preview/http/routes.ts` |
| `GET /api/preview/session` reports the context | same |
| Edge route applies the context through the one resolver | `domains/edge/http/api.ts` (single hunk) |
| Three selectors in the canvas toolbar + Open preview / Share / Exit | `client/src/editor/components/canvas/EditorCanvasPreviewBar.tsx` + `client/src/editor/preview/**` |
| Review shares: create, open, status, approve/request-changes, revoke | `domains/preview/shares.ts`, `http/routes.ts`, `http/review-page.ts` |
| Wire contracts + route table | `packages/contracts/src/edge.ts` (importable as `@noname/contracts/edge`) |
| Five-check staging script | `scripts/preview-staging-checks.mjs`, [PREVIEW-STAGING-CHECKS](PREVIEW-STAGING-CHECKS.md) |

## 3. Decisions

### D-1. The view context lives in the signed cookie, not in the URL

| Option | Cost | Blast radius | Rollback | Verdict |
|---|---|---|---|---|
| Keep URL parameters, add a "sticky" query to every internal link | low | every link + the renderer | trivial | **rejected** — impossible to keep honest: user content, redirects and third-party links all drop it; two sources of truth |
| Server-side "preview session" table keyed by session id | medium | new table (migration lane), lookup per request | hard | rejected — a table for 1h of ephemeral browser state; the cookie already is that record |
| **Signed cookie carrying the axes** | low | preview domain + one edge hunk + toolbar | delete the cookie / revert the mint | **chosen** |

Precedent: Sanity's Presentation tool sets a `HttpOnly` **perspective cookie** after verifying a preview
secret, precisely so the iframe and every navigation resolve the same perspective; Next.js "draft mode"
enables previews with a cookie rather than a parameter; Payload/Strapi document draft preview as a
*configured* URL because they have no per-request context to carry. Our preview cookie already existed for
the environment; this extends it rather than inventing a second mechanism.

### D-2. "Revision" is live vs preview, and it is stated as a limit

The content model keeps **one** preview row per `(org, type, key, segment, environment)`; publishing to
preview archives the previous preview sibling (`domains/documents/adapters/postgres.ts`
`publishToPreview`). A historical snapshot is therefore **not renderable**: its content refs would resolve
against an older set while the layout would come from the current preview rows. Offering "an older
revision" would be a selector that lies, so the revision axis is `preview` (pending changes) and `live`
(what visitors see). The snapshot id still travels in the context (it is what the approval binds to), but
it is not a user-selectable revision until the model keeps per-snapshot layout rows — recorded as a real
gap, not hidden behind a menu.

### D-3. The review share is a `documents` row of type `review_share`, not a migration

REVIEW-LINK-OPTIONS §4 rejects a stateless HMAC URL (option A) because it "cannot revoke one link; cannot
represent approved" — and P3's acceptance list is exactly revocation, expiry and stale approval. So the
share needs durable state (option B).

A new table would be the obvious home, but this wave's migration lane is L5 (`LANE-PLAN` §2, "never two
migration lanes"), and the repo's own schema documents the supported alternative at
`domains/documents/schema.ts:15-30`: *"Adding a type = one `documentTypes` row + one handler; NO migration,
NO new table."* The forms domain already stores its form rows and frozen versions exactly this way
(`FORM_DOCUMENT_TYPE`, `FORM_VERSION_DOCUMENT_TYPE`), through the same `DocumentRowStore` create/find/update
methods. A `review_share` row is created draft, never published, never resolved, and never returned by a
content read (every content read names its own type), so it inherits tenancy from `(org, type, key)` in SQL
and no adapter is added.

| Option | Cost | Verdict |
|---|---|---|
| New `review_shares` table + migration | schema diff, drizzle, migration numbering | **rejected this wave** — collides with L5's migration range; the schema's polymorphic row is the recorded pattern (form rows, assets, page trees) |
| Stateless signed URL | hours | rejected — no revocation, no approval state (REVIEW-LINK-OPTIONS §4) |
| In-process map | hours | rejected — dies on restart and in multi-instance; "revoked" would be a lie |
| **`documents` row, type `review_share`** | ~1 day | **chosen** |

Stated limit: a share row is a row in the shared documents table. A future query that lists *all* documents
of a tenant would see it unless it names content types; the existing list paths all name a type. If shares
ever need their own indexes or retention policy, moving to a dedicated table is a mechanical port with this
port shape unchanged.

### D-4. The reviewer's page is server-rendered HTML; approval is a form POST

The reviewer has no session and no client bundle. A React route would have to be wired into
`use-app-page-loader` (out of scope and forbidden), and an iframe of the storefront is impossible in
production: the edge's CSP sets `frame-ancestors 'none'` (`packages/workers/src/csp.ts:45`). So the link
opens a small server-rendered page: the page link, the changeset, the decision forms, the state. It is the
same shape as a hosting provider's password-gated deploy preview, needs no JS, and works in dev and prod.

Authorization is the **token plus the live row**, verified on every request: revoked → 404, expired → 410,
unknown → 404. An anonymous reviewer is never redirected to a login page (asserted in the route tests and
probed by the staging script).

### D-5. Stale approval is computed from a canonical snapshot fingerprint

On approve, the server hashes the snapshot's preview rows (identity, version and payload; keys sorted, ids
and timestamps excluded). A republish of the same changeset replaces rows, so the hash changes and the next
read reports `stale: true` instead of an approval that no longer describes what is published. This is
REVIEW-LINK-OPTIONS §7's "the detail that decides whether this is real".

The verdict is exposed twice: `GET /api/preview/share/:token/status` for the link, and
`reviewShareService.approvalForSnapshot(orgId, snapshotId)` for the **promote guard** — the newest
non-revoked decision that governs a changeset, with `stale` already computed. The guard itself (refusing
promotion of a stale approval without an acknowledgement) lives in
`domains/documents/http/routes/snapshots.ts`, which is outside this lane's paths: it is a three-line wiring
request in the handoff, not a missing decision.

## 4. Wiring requests (the integrator applies)

1. `packages/server/src/bootstrap.ts:463` — `app.route("/api/preview", createPreviewRoutes());` →
   `createPreviewRoutes({ shareStore: storage });` (`storage` is the `DocumentStorage` already in scope).
   Until this lands, the session routes work and the share routes answer **503** with a message naming the
   missing store. That is deliberate: a feature that is compiled but not mounted says so.
2. `packages/contracts/src/index.ts` — optional: re-export the preview schemas so `@noname/contracts` also
   exposes them. The lane used a `./edge` subpath export instead
   (`packages/contracts/package.json`) so this hot file stayed untouched; moving the export to the barrel is
   a two-line change and the imports are then `@noname/contracts`.
3. `packages/catalog` — the toolbar's strings are literal because the editor shell's labels are catalogue
   props (`@noname/catalog/editor-components`). Proposed keys if the integrator wants them i18n-able:
   `previewLocaleLabel`, `previewAudienceLabel`, `previewRevisionLabel`, `previewOpenLabel`,
   `previewShareLabel`, `previewExitLabel`, `previewShareCopiedLabel`, `previewAudienceLockedHint`.
4. `packages/server/src/domains/documents/http/routes/snapshots.ts` (promote, ~line 84) — ask the preview
   domain for the verdict and refuse a stale approval without an acknowledgement:

   ```ts
   // injection: the composition root passes `preview: { approvalForSnapshot }` into the documents routes
   const approval = await preview.approvalForSnapshot(actor.orgId, snapshot.id);
   if (approval?.stale && body?.acknowledgeStaleApproval !== true) {
     return c.json({ error: "The approval for this changeset is stale", code: "CONFLICT" }, 409);
   }
   ```

   The verdict and its tests exist in this lane; only the refusal is the documents route's decision.

## 5. What this does not do (named, not smuggled)

- The promote route does **not** refuse a stale approval yet — the verdict it needs is
  `approvalForSnapshot` (§4 item 4); the refusal is the documents lane's change.
- The reviewer's decision does not notify the agency — notifications composition is not in this lane.
- No share list UI; a share is shown when created and its status can be refreshed. A durable list is
  `GET /api/documents` by type, a small follow-up once the row type is wired.
- S5 (default filtering of preview rows in reports) is gated and its trigger is unobserved —
  recorded in [PREVIEW-STAGING-CHECKS](PREVIEW-STAGING-CHECKS.md).
