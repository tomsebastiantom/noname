# Preview comments and the decision trace — D3 + D4

**Lane:** L11 `preview-comments` · **Base:** `8083e99b` · **Branch:** `lane/L11` · **Date:** 2026-12-05

Implements PREVIEW-IMPLEMENTATION-PLAN **P4** (per-section comments) and **P5** (the decision trace that
replaces impersonation), carrying forward the seam from
[PREVIEW-VIEW-CONTEXT-AND-REVIEW-LINKS](PREVIEW-VIEW-CONTEXT-AND-REVIEW-LINKS.md) (D1/D2: signed view context
and review shares).

---

## 1. Root cause — the review loop had no conversation and no explanation

P3 ended with a reviewer who can approve or request changes against a changeset, and an agency that can read
the verdict. Two things were missing, and both are the same defect at different layers:

1. **A verdict with no reasons.** The share row stores `decision`, `decidedAt` and the canonical
   `approvalFingerprint`; nothing stores *what* the reviewer objected to. A "changes requested" therefore
   arrives as a state change with no addressable subject, so the only way to find out what is wrong is to
   ask the reviewer out of band. P4's per-section comment is the missing half of the loop.
2. **A promotion with no account of itself.** The promote route copies a changeset to live and writes
   `content_snapshots.promoted_at`; it records neither the actor nor the verdict it acted on, and `stale`
   exists only as a computed boolean inside `approvalForSnapshot`. So "why did this version go live" cannot
   be answered from the record — which is exactly why the plan replaced **impersonation** with a trace: if
   you cannot read the reason, the temptation is to become the user and watch.

The design assumption that allowed both: preview was built as a *read* seam (a signed context over
environment-scoped rows). Reviewable decisions were added later as rows on the `documents` table, and a
`documents` row is content — it has no place for a thread and no place for a decision log. Adding either by
bending that table would have made the content table a message store.

**Why this shape fixes it.** Comments become their own aggregate (a table, a service, an adapter) keyed by
the stable pair `(changeset, element)`; the trace is a *read model* over rows that already exist
(changeset + shares + comments + the same fingerprint the guard compares), so it cannot drift from the guard
that decides. The one fact nothing records — who promoted — is reported as `unattributed` rather than
guessed, and is a wiring request (§5.2) instead of a silent invention.

---

## 2. What shipped

| Piece | Where | Proof |
|---|---|---|
| `preview_comments` table + 3 indexes | `domains/preview/schema.ts`, `drizzle/0054_preview_comments.sql` | `migration-journal.test.ts` 4/4, `drizzle-kit check` |
| Comment service: add / list with carry-forward + orphaning / resolve+reopen / counts / timeline | `domains/preview/comments.ts` | `comments.test.ts` (17) |
| Postgres adapter (composition-root injected) | `domains/preview/adapters/postgres.ts` | compiled by `tsc`; routes exercised on the memory port |
| Decision trace: verdict, revision match, blockers, review history, comments, readable timeline | `domains/preview/trace.ts` | `trace.test.ts` (13) |
| Editor routes: `GET/POST /api/preview/comments`, `POST /api/preview/comments/:id/resolve`, `GET /api/preview/changesets/:id/trace` | `domains/preview/http/routes.ts` | `routes.test.ts` (+8 cases) |
| Reviewer write: `POST /api/preview/share/:token/comments` (token + live row) and the review page's thread + form | `http/routes.ts`, `http/review-page.ts` | `routes.test.ts`, `review-page.test.ts` (+2) |
| DTOs + route descriptors | `packages/contracts/src/edge.ts` | `check:contracts` 0 |
| Editor panel: comments by section, orphan group, resolve/reopen, one-line verdict, blockers, timeline | `client/src/editor/components/comments/PreviewReviewPanel.tsx`, `preview/review-model.ts`, `preview/review-api.ts`, `preview/use-preview-review.ts` | `review-model.test.ts` (10), `PreviewReviewPanel.test.tsx` (6) |
| Mount point (own path, no registry edit) | `client/src/editor/components/canvas/EditorCanvasPreviewBar.tsx` | rendered-markup test |

---

## 3. Decisions

### D1 — Comments get their own table, not a `documents` row

**Options.**

- **(a) A polymorphic `documents` row per comment** (the `review_share` precedent: "adding a type = one
  `documentTypes` row + one handler; NO migration, NO new table"). Zero migration, reuses `DocumentRowStore`.
- **(b) A dedicated `preview_comments` table** (chosen).
- **(c) An append-only event log** (add/resolve as events, state folded on read).

**OSS precedent.** Figma, Sanity and Contentful model comments as their own aggregate (thread + status +
anchor), not as documents; GitHub stores `pull_request_review_comment` in its own table with `path`/`line`
and an "outdated" marker instead of deleting it. The repo's own precedent for a high-volume, append-shaped
record is `document_ops` and `evidence_records` — dedicated tables with their own indexes.

**Why (b).** A thread is many rows per changeset, read in order for one page, filtered by anchor and
resolved state. The `documents` table's uniqueness is `(org, type, key, segment, environment)` — an identity
for content — so every comment would need a synthetic key and its fields would live in free-form JSON parsed
on every read. `shares.ts` chose a document row for *six singleton fields*; that argument does not stretch to
an unbounded, high-write thread table. **Why not (c):** folding events on every read moves the "resolved"
precedence rule into every reader, and the volume/latency trade is worse for a small table.

**Rollback.** Drop `preview_comments` (one migration); the service is behind `PreviewCommentStore`, so no
caller changes.

### D2 — Anchor to `(changeset, page, element)`; carry-forward and orphaning are **derived reads**

**Options.** (a) Copy the thread forward into each new changeset at publish time; (b) anchor to the document
row id; (c) anchor to `(snapshotId, pageKey, elementId)` and decide at read time (chosen).

**OSS precedent.** GitHub review comments keep `(path, line)` and display "outdated" when the diff moves
under them rather than migrating comments into the new diff; Figma keeps a comment on a deleted layer and
shows it in an orphaned state with its last location. Both refuse to duplicate the thread.

**Why (c).** A document id dangles on the first republish (publish upserts the preview row; a new changeset
creates new ids — `publishToPreview` in `documents/adapters/postgres.ts`). Copy-on-publish would duplicate
threads so "resolved" could be true in one copy and false in another, and it needs a writer that runs on
every publish. A derived read is one row per thread forever: reading changeset Y includes comments made on Y
and on earlier changesets for the same page whose `elementId` still exists in Y's published layout;
otherwise they are returned as `orphaned` with their stored `elementPath` (the "last known path" P4 asks
for). A comment made on a **later** changeset is not shown for an earlier one — it had not happened when
that version was published.

**Cost, stated.** The layout-element set is read once per page per request (`findSnapshotDocument`), and a
snapshot that did not publish the page fails closed (comments there read as orphaned rather than assumed
alive).

### D3 — The reviewer writes by token + row, and only a changeset-level note

**Options.** (a) No reviewer write at all (agency-only comments); (b) a reviewer identity/account; (c) the
signed share token plus its live row, with the author derived from the row (chosen).

**OSS precedent.** The approval route already authorizes this way ("the token plus the row"), and hosting
providers' preview comments either require an account (Vercel/Netlify comments) or issue a scoped
capability link. An anonymous-*unauthenticated* write is the thing to avoid; a revocable, expiring,
changeset-scoped credential is not anonymity.

**Why (c).** "No anonymous write" means no write without a credential bound to the object. The token names
the changeset (so the body cannot redirect the comment), the row must be live and unrevoked, the author is
`share:<shareId>` and cannot be typed in, and **resolving has no share-scoped route at all** — the P4
criterion "a client cannot resolve or delete". The reviewer's note is changeset-level (`pageKey = ""`)
because the reviewer has no editor spec to address an element; it appears in the editor panel's thread,
which lists the page's comments *and* the changeset notes.

**Rejected (b).** A reviewer identity is P3's own design work (accounts/SSO for clients) and would smuggle
an auth decision into a preview lane.

### D4 — The trace is derived, not logged; `blockers` is the guard's input

**Options.** (a) A durable `preview_decision_traces` table written on promote; (b) derive from the
changeset row + share rows + comments (chosen); (c) parse the audit/evidence stream.

**OSS precedent.** GitHub's merge box derives "why can/can't this merge" from reviews + checks + branch
protection rather than storing a separate decision log; this repo's
`notifications/consent-operations.explain` answers "why was this suppressed" by asking the gate, explicitly
"the gate's answer, not a second opinion".

**Why (b).** A written log is a second source of truth that can disagree with the guard — and the
disagreement surfaces exactly at promotion. Every fact the trace reports already exists durably: the
changeset (creator, state, promotion time), the shares (issuer, verdict, decided-at, approval fingerprint,
revocation, last view), the comments. `stale` is recomputed with the *same* `snapshotFingerprint` the promote
guard uses, so the trace cannot call a stale approval fresh. **Why not (c):** nothing preview-related is
audited today, and the audit stream is platform/tenant-scoped rather than changeset-scoped.

**Attribution is read, not asserted.** The promote handler writes an audit row naming the actor and the
blockers it accepted (round 2), and the trace **reads** it through an optional audit reader (round 3): the
promotion step shows the role, and its detail carries the actor id and what was accepted. Without an audit
reader mounted, or when the read fails, the step says `actor: "unattributed"` and why. The trace never
invents a name: an unattributed promotion is a fact about the record, not about the reader.

**Cost, stated.** Each trace takes one snapshot-scoped, id-ordered scan of the changeset's preview rows
(round 2: `listSnapshotDocuments`), which also serves every share's `stale` comparison. At most
`FINGERPRINT_ROW_CAP` (20 000) rows are hashed; above that the revision is reported `truncated`, approvals
are refused and the trace reports `fingerprint_truncated`. A trace is an operator read, not a hot path.

### D5 — Migrations: 0054 only, generated, journal + snapshot committed

**Options.** Hand-written SQL + backfilled snapshot (rejected: `migration-journal.test.ts` records that
exact failure for 0039/0040); generated by `drizzle-kit` (chosen).

Range reserved for this lane is **0054–0057**; only 0054 is used. `drizzle-kit generate` created
`0054_preview_comments.sql`, appended the journal entry and wrote `meta/0054_snapshot.json`; a second
`generate` prints "No schema changes, nothing to migrate" (so the snapshot is the schema's current truth) and
`drizzle-kit check` is green. The journal (`meta/_journal.json`) and the snapshot are the integrator's
merge-time handoff per LANE-PLAN §6.

### D6 — The panel lives inside the preview bar, collapsed, and is presentational

**Options.** (a) A new editor panel registered in the client platform registry (hot file, integrator edit);
(b) a sibling section rendered by `EditorCanvasPreviewBar` (chosen); (c) a separate route.

**Why (b).** The bar already holds the changeset selection and the `usePreviewContext` instance; calling that
hook a second time would double every preview fetch. The panel is collapsed by default (counts and the
verdict are visible in the toggle row) so the canvas keeps its height, and it is a pure props component so
`renderToStaticMarkup` can pin the shipped markup — the repo's existing pattern for a component with a guard
worth testing.

---

## 4. What this does not do (named, not smuggled)

- **No comment notifications.** A reviewer note does not email or notify the agency; notifications
  composition is not in this lane's paths.
- **No reviewer name or account.** A reviewer's note is attributed to the link ("Client reviewer"), and a
  member to the role ("Agency member"): this domain has no users read model to turn a UUID into a name, and
  printing the UUID is worse than the role. A display name needs the users read model (outside the lane).
- **No comment editing or deletion.** Resolve/reopen is the only mutation after write: an edited comment is
  a rewritten history, and "delete" would let a client erase what they asked for.
- **P5's resolution trace is not built** — D4 ships the *promotion* decision trace; the audience/variant/
  flags/capabilities resolution trace is open work (§7).
- **No live walk from this lane.** §6 is the exact walk the coordinator runs after the merge.

---

## 5. Wiring requests (the integrator applies)

The promote guard itself is **in the lane** (`domains/documents/http/routes/snapshots.ts`): no
acknowledgement snippet remains in the D2 doc. What lands at merge is the composition-root wiring, because
`bootstrap.ts` is a hot file.

### 5.1 Mount the comment store and the promotion guard (mandatory — routes are 503 until then)

`packages/server/src/bootstrap.ts`:

1. Beside the documents-storage import (line 38
   `import { createPostgresDocumentStorage } from "./domains/documents/adapters/postgres";`) add:

   ```ts
   import { createPreviewTrace } from "./domains/preview";
   import { createPostgresPreviewStore } from "./domains/preview/adapters/postgres";
   ```

2. Before `mountDocumentRoutes(...)` (line 248), build the two stores and the guard — `db` and `storage` are
   in scope from line 235:

   ```ts
   const previewStore = createPostgresPreviewStore(db);
   // The evidence domain is mounted after the documents routes (line 372), so both audit directions are
   // late-bound, exactly like `siteDomain` below.
   let evidenceAudit: EvidenceService | undefined;
   const previewAudit = {
     listAudit: async (orgId, subjectType, subjectId) =>
       evidenceAudit ? evidenceAudit.listAudit(orgId, subjectType, subjectId) : [],
   };
   const previewTrace = createPreviewTrace({
     documents: storage,
     commentStore: previewStore,
     audit: previewAudit,
   });

   // This exact shape is typechecked (round 4): `PreviewAuditReader.listAudit` accepts rows whose
   // `occurredAt` is optional, because `EvidenceAuditEvent.occurredAt` is — so passing
   // `evidence.service.listAudit` through compiles rather than failing with TS2322.
   ```

3. Pass the guard into the documents mount (line 248). The evidence domain is mounted later (line 372), so
   the audit sink is late-bound exactly like `siteDomain` already is:

   ```ts
   // declared beside `let siteDomains: SiteDomainService | undefined;` (line 247)
   let promoteAudit: ((input: {
     orgId: string;
     action: string;
     actorType: "user";
     actorId: string;
     subjectType: string;
     subjectId: string;
     metadata?: Record<string, unknown>;
   }) => Promise<unknown>) | undefined;

   // in the mountDocumentRoutes deps (line 248)
   preview: {
     trace: (orgId, snapshotId) => previewTrace.trace(orgId, snapshotId),
     audit: async (input) => {
       if (!promoteAudit) throw new Error("promote audit is used before the evidence domain is mounted");
       await promoteAudit(input);
     },
   },

   // after `mountEvidenceRoutes` (line 372)
   promoteAudit = (input) => evidence.service.audit(input);
   ```

   Without the guard the promote route answers 503; with it, promotion is refused (409) for
   `no_approval`, `changes_requested`, `stale_approval`, `changeset_closed` and `fingerprint_truncated`,
   and an acknowledged promotion is audited with the blocker codes it accepted.

4. Line 552 becomes:

   ```ts
   app.route(
     "/api/preview",
     createPreviewRoutes({ shareStore: storage, commentStore: previewStore, audit: previewAudit }),
   );
   ```

Until this lands, the comment and trace routes answer **503** naming the missing store, and the promote
route answers **503** naming the missing guard — deliberately, so a compiled-but-unmounted feature says so
instead of 404ing or, worse, promoting unguarded.

`db` and `storage` are already in scope there. Until this lands, the comment and trace routes answer **503**
with a message that names the missing store (`commentsUnavailable` in `routes.ts`) — deliberately, so a
compiled-but-unmounted feature says so instead of 404ing.

### 5.2 The promotion guard is **in the lane** (no snippet to apply)

`packages/server/src/domains/documents/http/routes/snapshots.ts` now: refuses with 503 when no guard is
mounted, parses `{ acknowledge?: boolean }` (`previewPromoteSnapshotInputSchema`), asks
`deps.preview.trace(...)` for the blockers, refuses with 409 unless `acknowledge === true`, promotes, and
writes the `preview.changeset.promoted` audit row naming `actor.createdBy` (audit failure is swallowed with
`noteSwallowed` because the promotion already committed — the trace then reports `unattributed`).

The only wiring left is §5.1 item 3 (`preview: { trace, audit }` into `mountDocumentRoutes`) and the audit
sink's late binding to the evidence domain.

### 5.3 Optional — contracts barrel

The new schemas are exported from `@noname/contracts/edge` (the D1/D2 lane's choice, so the barrel hot file
stays untouched). Re-exporting them from `packages/contracts/src/index.ts` is a cosmetic follow-up.

### 5.4 Optional — catalogue strings

The panel's labels are literal (`Add comment`, `Decision trace`, …) because the editor shell's strings are
catalogue props. Proposed keys: `previewReviewToggle`, `previewReviewAddComment`, `previewReviewResolve`,
`previewReviewReopen`, `previewReviewDecisionTrace`, `previewReviewNoChangeset`.

---

## 6. The live walk (coordinator, after merge)

1. Sign in as an editor on the storefront host whose tenant has a preview changeset (`yogastore.localhost:5173`).
   The earlier stack note applies: walk the client dev origin, not the built edge.
2. Editor → select a section in the canvas → **Review** in the preview bar → type "tighten the headline" →
   **Add comment**. Expect the thread under the section label (`Header › …`, derived from the changeset's
   spec) with `open`, and the toggle row to read `1 open · 0 resolved on this page`.
3. **Share for review** with that changeset selected, copy the link, open it in a second tab. The review
   page now lists the section thread **read-only** (anchor + author role) above the comment box; post "the
   price is wrong" → the page reloads with the note under "Reviewer".
4. Back in the editor → **Refresh** in the review panel. Expect two threads: the section one and the
   changeset-level note (`Whole version`).
5. Open **Decision trace**. Before approving: "No reviewer has decided on this changeset yet." and one
   blocker, *No reviewer has decided…*. Approve on the review page → **Refresh** in the editor → expect
   "Approved at revision `<8 hex>` — ready to promote." and **no** blocker.
6. Add a second reviewer decision of *Request changes* → Refresh → the headline says the reviewer asked for
   changes and the blocker is *The reviewer asked for changes…*; then try **Promote**: expect **409** and the
   same sentence. Approve again and republish the changeset → **Refresh**: "Approved, but the changeset was
   republished since — the approval is stale." and the *stale* blocker. This is D4's acceptance in one screen
   (stale **and** changes_requested both refuse).
7. Promote the changeset (with the single acknowledgement if a blocker is accepted). Expect the trace to show
   *Promoted to live*, state `promoted`, and — when §5.1's audit wiring is mounted — a promoting step
   attributed to the acting member; without it the step reads `unattributed` (the recorded gap).
8. Resolve the section comment in the editor → it moves to `resolved` and `Reopen` appears; the reviewer's
   page shows it struck through as resolved. Resolve an **orphaned** thread too: it must be closable.

Record: URL, screenshot, and the trace text at steps 5–7.

---

## 7. Round-2 review response (2026-12-05, same round)

Two reviews landed on the first commit. Everything below is fixed in the lane, with the test that pins it.

### P0 — orphan detection read the wrong payload path

`comments.ts` read `data.elements`, but a stored layout is `{ spec: { root, elements } }`
(`layouts.service.ts:53`). Every element-anchored comment was therefore orphaned in production while the
fixture agreed with the bug. **Fix:** read `data.spec.elements`; `previewDocumentRow` now carries
`{ spec }`; `comments.test.ts` asserts both directions (a real-shaped layout yields `orphaned:false`; an
element removed from `spec.elements` yields `true`).

### P1 — one promotion guard, one ack flag, one entry point

The promote handler now refuses on `trace.promotion.blockers` (stale, changes-requested, closed,
truncated, none), accepts one `{ acknowledge: true }` flag, audits the actor, and answers 503 when the guard
is not mounted. The D2 doc's `approved && stale` snippet is deleted (it would have allowed a
changes_requested promotion). `governingEntry` is shared by `approvalForSnapshot` and the trace, and a
cross-test asserts the two agree for approved/stale/changes_requested/revoked. D4 is recorded **PARTIAL**
until the composition root mounts the guard.

### P1 — P5 was substituted, not delivered

Recorded as a **re-scope**: the plan's P5 block carries a dated note, and the backlog D4 row says
"PARTIAL (re-scoped)". What shipped is the *promotion* decision trace; the resolution trace
(audience/variant/flags/capabilities) is open work that needs other domains' read models.

### P1 — the freshness guarantee was unordered and silently capped

`snapshotFingerprint` paged `listDocuments` with no `ORDER BY` and truncated at 5 000 rows. **Fix:** a
snapshot-scoped `listSnapshotDocuments(orgId, snapshotId)` on `ContentSnapshotStore`, ordered by `id`;
`snapshotRevision` returns `{fingerprint, documents, truncated, pageKeys}`; truncation is a
`fingerprint_truncated` blocker, approval refuses above the cap, and the trace reports it. A test drives a
revision over the cap; another asserts one scan per trace.

### P2s folded

- `elementPath` has a producer: derived from the changeset's spec at write (root wrapper omitted), never
  sent by the client.
- Orphans are resolvable (state, not location), and the panel no longer disables their Resolve control.
- The panel counts **this page** and the trace counts **the version**, both labelled; the trace's count
  includes carried threads.
- The reviewer form is hidden when the store is unmounted, and an unmounted/closed form post renders a styled
  page instead of JSON.
- `actorId` duck-typing deleted: the route uses the guard's typed `actor.userId`.
- The toolbar no longer subscribes to the whole editor session (the shell passes `pageKey` and the selected
  element); the panel is a sibling array element, not a reindented wrapper.
- Author UUIDs are rendered as roles ("Agency member" / "Client reviewer"); a change-request timeline step
  says "No approval revision" instead of printing an unknown revision.
- The later-changeset gate breaks a same-millisecond tie by id.
- All four comment/trace routes are covered by the 503 test.
- The bar now has a **render** test of the mount (hooks mocked), replacing the source-grep claim.
### Round 3 — verification fixes (2026-12-05)

- **Blocker: the runtime schema omitted `preview_comments`.** `drizzle.config.ts` listed
  `domains/preview/schema.ts` for migrations, but `src/drizzle.ts` never spread it, so the table was
  migrated and invisible at runtime — exactly what `schema-lists.test.ts` exists to catch. `previewSchema` is
  now imported and spread; the **full** server suite is the gate that catches it, not the scoped run.
- **Bug: `{acknowledge:true}` bypassed `changeset_closed` and then answered 500.** The guard now
  distinguishes *judgement* blockers (`no_approval`, `changes_requested`, `stale_approval`) from *structural*
  ones (`changeset_closed`, `fingerprint_truncated`): the acknowledgement can accept the first group only,
  the second always refuses with 409, and a test drives `closed + acknowledge:true` (no promote, no audit).
- **Attribution is now read, not asserted.** `PreviewTraceDeps.audit?: PreviewAuditReader` reads the
  `preview.changeset.promoted` audit row (newest wins, best-effort with `noteSwallowed`), so the promotion
  step shows the role, the actor id and the accepted blocker codes; without a reader it says
  `unattributed` and why. The editor's trace route takes the same reader (`PreviewRouteDeps.audit`), so the
  guard and the panel attribute the same promotion identically.
- **Docs corrected:** the D2 doc no longer claims a 5 000-row paged fingerprint or that the promote route
  ignores stale approvals; the test counts here match the files (17 / 13 / 10 / 6).
- **Assertions strengthened:** the 20 001-row test now asserts `decide` returns `{kind:"too_large"}` and that
  no approval was stored, and the bar test asserts the markup is the toolbar root followed by the panel
  section (no wrapper introduced), instead of comparing against the first `</div>`.
### Round 4 — the documented wiring must compile (2026-12-05)

- **B1:** `PreviewAuditReader.listAudit` required `occurredAt: Date`, but `EvidenceAuditEvent.occurredAt` is
  optional, so "pass `evidence.service.listAudit`" failed `tsc` with TS2322 — a handoff snippet that does not
  compile is worse than none. The reader now takes `occurredAt?: Date`, `promotionStep` orders by
  `occurredAt ?? recordedAt` (a row without the former still orders and attributes; it cannot throw outside
  the read's try/catch), and the §5.1 snippet was compiled against the real types in a scratch check (the
  counterfactual with the old type reproduces TS2322 at the snippet's assignment).
- **Tests added:** “takes the newest promotion row when the audit read returns several (out of order)” — three
  rows, one without `occurredAt`, one of a different action, asserting the newest *by time* wins rather than
  arrival order; and “says so when no promotion row is found, even though the changeset is promoted”.
- **Nits:** the acknowledgement set is typed from the contract enum
  (`ReadonlySet<PreviewTraceBlocker["code"]>`) and moved inside the route factory so the module docblock stays
  attached to `registerSnapshotRoutes`; the bar test now asserts the first rendered tag carries
  `role="toolbar"` instead of binding to a Tailwind class prefix.
