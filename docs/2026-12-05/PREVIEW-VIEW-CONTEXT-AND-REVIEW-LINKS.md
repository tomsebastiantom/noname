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
2. the **preview tab** could never be opened as an audience from the editor, because the client deliberately
   never forwarded the parameter in edit mode. (The *canvas* is a different surface: the edge service ignores
   the audience preview in edit mode on purpose — `edge/service.ts:381` `options.preview && !options.edit` —
   so the canvas always edits the default variant. The defect was the missing preview tab context, not a
   canvas that failed to apply one.)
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
| Session payload = view context + the share it came from; legacy tokens (no new fields) still verify as `preview` | `domains/preview/token.ts` |
| One precedence rule (explicit query > session; `tenant:manage` re-checked per request; a **share-derived** session's audience is trusted; live drops the snapshot) | `domains/preview/view-context.ts` |
| Mint accepts the whole context; audience axis requires `tenant:manage`; locale/snapshot validated | `domains/preview/http/routes.ts` |
| `GET /api/preview/session` reports the context, and reads `{active:false}` when the cookie's org is not the request's | same |
| Edge route applies the context through the one resolver, and 400s a malformed explicit `?locale=` | `domains/edge/http/api.ts` (single hunk) |
| Four selectors in the canvas toolbar (locale / audience / revision / changeset) + Open preview / Share / Revoke / Exit | `client/src/editor/components/canvas/EditorCanvasPreviewBar.tsx` + `client/src/editor/preview/**` |
| Review shares: create (validated changeset), open, status, approve/request-changes, **revoke** | `domains/preview/shares.ts`, `http/routes.ts`, `http/review-page.ts` |
| Edge declares the reviewer's routes public (P0 — without this every link 401'd at the worker) | `workers/src/routes/route-manifest.ts` + `preview-exit-guard.ts` |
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

**Who may use a session's audience.** The cookie is signed and minted by the server, so its audience is a
server-authorized value, not a client claim. An editor's session still needs `tenant:manage` at request time
(a role can be revoked); a **reviewer's** session does not, because it carries the share id and that row's
audience was authorized when the share was created. Without that distinction the reviewer's anonymous
permission set dropped the audience and the page rendered the default while naming the audience — the
approval then bound a render the reviewer never saw.

### D-2. "Revision" is live vs the published changeset, and the limit is named

The content model keeps **one** preview row per `(org, type, key, segment, environment)`; publishing to
preview **upserts** that row in place (`domains/documents/adapters/postgres.ts` `publishToPreview` — it does
not archive a sibling, and it does not bump `version`). Two consequences:

- a historical snapshot's *layout* is not renderable, so "which revision" is `live` vs `preview` — the
  revision selector says "Preview — published changeset", not "pending changes": a draft edited after the
  last publish-to-preview is **not** in the preview until it is published again.
- because a republish mutates rows in place, the stale-approval fingerprint hashes the **payload**, not the
  row id or version (a version bump does not happen).

The changeset id still travels in the context, and the toolbar now carries it as an explicit selector: a
share binds to the changeset the user chose, and a link is refused (not silently bound) when none is chosen.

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
probed by the staging script). Every response is `no-store` (a revoked link must stop rendering immediately,
including through a shared cache) and the cookie is set only after the status reads successfully, so a dead
link never hands out a session on its way to the error page.

**The link must reach the origin.** `workers/src/routes/route-manifest.ts` declares which paths skip the
edge JWT gate; everything else under `/api/*` is authenticated. The reviewer's link is built on the tenant
origin, so it crosses the worker: without declaring `share/:token`, `.../status` and `.../approval` public,
they answer 401 at the edge and the origin never sees them. They are declared public with `orgFrom: "host"`,
and the approval route joins the cross-site guard (`preview-exit-guard.ts`) because it records a decision.
Minting, share creation and revocation stay undeclared — the JWT gate applies, which is the intent.

**Revocation is a product path, not an OPS note**: `POST /api/preview/share/:token/revoke`
(`content:draft_write`, tenant-checked), a *Revoke link* action in the toolbar, and the link 404s on the
next read. The reviewer's already-issued cookie cannot be re-checked per request without a store lookup on
the render path, so it is **clamped to ten minutes** (`REVIEW_SHARE_SESSION_TTL_MS`): that is the revocation
window for the derived session, stated rather than left at an hour.

### D-5. Stale approval is computed from a canonical snapshot fingerprint

On approve, the server hashes the snapshot's preview rows (identity and payload; keys sorted, ids and
timestamps excluded). A republish of the same changeset **upserts** those rows, so the hash changes and the
next read reports `stale: true` instead of an approval that no longer describes what is published. This is
REVIEW-LINK-OPTIONS §7's "the detail that decides whether this is real".

The verdict is exposed twice: `GET /api/preview/share/:token/status` for the link, and
`reviewShareService.approvalForSnapshot(orgId, snapshotId)`, returning an explicit
`{decision, stale, decidedAt} | null` — `approved && !stale` is the only promotable state;
`changes_requested` is not an approval, and an approval that is stale is no longer true. Expired links'
decisions still govern: expiry ends the reviewer's access, not the review. Revoked links' do not.

**Updated 2026-12-05 (L11 round 3):** the refusal is no longer a wiring request. The promote handler
consumes `trace.promotion.blockers` (the same list the editor reads) as the single guard, with one
`acknowledge` flag and an audit row; `approvalForSnapshot` is now the **cross-check** the trace is tested
against, not a second rule. The fingerprint no longer pages the org's rows: `listSnapshotDocuments` is
snapshot-scoped and ordered by id, the cap is 20 000 rows, and a changeset above it is refused with
`fingerprint_truncated` instead of being hashed over a truncated row set.

## 4. Wiring requests (the integrator applies)

1. `packages/server/src/bootstrap.ts:463` — `app.route("/api/preview", createPreviewRoutes());` →
   `createPreviewRoutes({ shareStore: storage });` (`storage` is the `DocumentStorage` already in scope).
   Until this lands, the session routes work and **every** share route answers **503** with a message naming
   the missing store. That is deliberate: a feature that is compiled but not mounted says so.
2. `packages/contracts/src/index.ts` — optional: re-export the preview schemas so `@noname/contracts` also
   exposes them. The lane used a `./edge` subpath export instead
   (`packages/contracts/package.json`) so this hot file stayed untouched; moving the export to the barrel is
   a two-line change and the imports are then `@noname/contracts`.
3. `packages/catalog` — the toolbar's strings are literal because the editor shell's labels are catalogue
   props (`@noname/catalog/editor-components`). Proposed keys if the integrator wants them i18n-able:
   `previewLocaleLabel`, `previewAudienceLabel`, `previewRevisionLabel`, `previewChangesetLabel`,
   `previewOpenLabel`, `previewShareLabel`, `previewRevokeLabel`, `previewExitLabel`,
   `previewAudienceLockedHint`.
4. **Superseded 2026-12-05 — one guard, not this snippet.** The refusal now lives in the promote handler
   itself (`domains/documents/http/routes/snapshots.ts`) and consumes `trace.promotion.blockers` from the
   preview decision trace — the same list the editor reads, covering `no_approval`, `changes_requested`,
   `stale_approval`, `changeset_closed` and `fingerprint_truncated`, with one `acknowledge` flag and an audit
   row. This item's original snippet refused only `approved && stale`, which would have let a
   `changes_requested` changeset be promoted; it is deleted rather than kept as a second rule. The
   composition root passes `preview: { trace, audit }` into the documents mount
   ([L11 doc §5](L11-COMMENTS-AND-DECISION-TRACE.md)). `approvalForSnapshot` remains the cross-check the
   trace is tested against, not a second guard.
5. `packages/client/src/main.tsx` (storefront shell) — the reviewer's decision form lives on the review
   page they open, not on every page of the storefront. To put a review bar on the browsed page as well:
   `GET /api/preview/session` now reports `shareId` when the cookie came from a share, so the bar can render
   *Approve / Request changes* (posting to `POST /api/preview/share/<token>/approval` with the token from the
   session's share id — the token itself is not in the session; render the review page link instead). Until
   then the reviewer's home is the review page, and this doc records the gap.

## 5. What this does not do (named, not smuggled)

- ~~The promote route does not refuse a stale approval yet~~ — **superseded 2026-12-05**: it refuses every
  `trace.promotion.blockers` entry (stale, changes-requested, no approval, closed, truncated) and audits the
  actor; see [L11 doc §3 D4](L11-COMMENTS-AND-DECISION-TRACE.md).
- The reviewer's decision does not notify the agency — notifications composition is not in this lane.
- The storefront does not render a review bar on the browsed page; the review page is the reviewer's home
  (§4 item 5).
- The map from a share id to its token is not exposed: the session carries the share id, not the credential,
  so a page that wants to offer *Approve* must link to the review page.
- No share list UI; a share is shown when created, its status can be refreshed and it can be revoked.
- S5 (default filtering of preview rows in reports) is gated and its trigger is unobserved —
  recorded in [PREVIEW-STAGING-CHECKS](PREVIEW-STAGING-CHECKS.md).
