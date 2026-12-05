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
| Comment service: add / list with carry-forward + orphaning / resolve+reopen / counts / timeline | `domains/preview/comments.ts` | `comments.test.ts` (11) |
| Postgres adapter (composition-root injected) | `domains/preview/adapters/postgres.ts` | compiled by `tsc`; routes exercised on the memory port |
| Decision trace: verdict, revision match, blockers, review history, comments, readable timeline | `domains/preview/trace.ts` | `trace.test.ts` (8) |
| Editor routes: `GET/POST /api/preview/comments`, `POST /api/preview/comments/:id/resolve`, `GET /api/preview/changesets/:id/trace` | `domains/preview/http/routes.ts` | `routes.test.ts` (+8 cases) |
| Reviewer write: `POST /api/preview/share/:token/comments` (token + live row) and the review page's thread + form | `http/routes.ts`, `http/review-page.ts` | `routes.test.ts`, `review-page.test.ts` (+2) |
| DTOs + route descriptors | `packages/contracts/src/edge.ts` | `check:contracts` 0 |
| Editor panel: comments by section, orphan group, resolve/reopen, one-line verdict, blockers, timeline | `client/src/editor/components/comments/PreviewReviewPanel.tsx`, `preview/review-model.ts`, `preview/review-api.ts`, `preview/use-preview-review.ts` | `review-model.test.ts` (8), `PreviewReviewPanel.test.tsx` (5) |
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

**The one unrecorded fact — reported, not guessed.** The promote handler
(`domains/documents/http/routes/snapshots.ts`) writes no actor and no verdict, so a promotion is shown as
`actor: "unattributed"` with the gap in the detail. §5.2 is the wiring request that closes it (audit row +
guard refusal); when it lands, the trace's timeline gains the actor and the refusal is enforced by the same
`blockers` list.

**Cost, stated.** Each trace recomputes the changeset fingerprint, which pages the org's preview rows
(5 000-row cap, documented beside `snapshotFingerprint`). A trace is an operator read, not a hot path.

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
- **No reviewer name or account.** A reviewer's note is attributed to the link ("Client reviewer"), by
  design until P3 grows a reviewer identity.
- **No comment editing or deletion.** Resolve/reopen is the only mutation after write: an edited comment is
  a rewritten history, and "delete" would let a client erase what they asked for.
- **The promote guard is not enforced by the promote route yet** — `promotion.blockers` and
  `approvalForSnapshot` are the inputs; the refusal is the documents route's three lines (§5.2).
- **No live walk from this lane.** §6 is the exact walk the coordinator runs after the merge.
- The trace's promotion actor is `unattributed` until §5.2 lands (see D4).

---

## 5. Wiring requests (the integrator applies)

### 5.1 Mount the comment store (mandatory — the feature is 503 until then)

`packages/server/src/bootstrap.ts`:

1. Beside the existing documents-storage import (line 38
   `import { createPostgresDocumentStorage } from "./domains/documents/adapters/postgres";`) add:

   ```ts
   import { createPostgresPreviewStore } from "./domains/preview/adapters/postgres";
   ```

2. Line 552 becomes:

   ```ts
   app.route(
     "/api/preview",
     createPreviewRoutes({ shareStore: storage, commentStore: createPostgresPreviewStore(db) }),
   );
   ```

`db` and `storage` are already in scope there. Until this lands, the comment and trace routes answer **503**
with a message that names the missing store (`commentsUnavailable` in `routes.ts`) — deliberately, so a
compiled-but-unmounted feature says so instead of 404ing.

### 5.2 Refuse a promotion the trace refuses, and record the actor (closes D4's gap)

`packages/server/src/domains/documents/http/routes/snapshots.ts`, promote handler (~line 84), after
`getSnapshot` and before `promoteSnapshot`:

```ts
const trace = await previewTrace.trace(actor.orgId, snapshot.id);
const blockers = trace?.promotion.blockers ?? [];
if (blockers.length > 0 && body?.acknowledge !== true) {
  return c.json({ error: blockers[0]?.message ?? "Not promotable", code: "CONFLICT" }, 409);
}
```

and after a successful promote, write the audit row the trace reads for attribution:

```ts
await evidence.audit({
  orgId: actor.orgId,
  action: "preview.changeset.promoted",
  actorType: "user",
  actorId: actor.createdBy,
  subjectType: "content_snapshot",
  subjectId: snapshot.id,
  metadata: { promoted: result.promoted, blockersAcknowledged: blockers.map((b) => b.code) },
});
```

The trace already reports the gap honestly; this wiring is what turns `unattributed` into a name.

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
   **Add comment**. Expect the thread to appear under the section's label with `open`, and the toggle row to
   read `1 open · 0 resolved`.
3. **Share for review** with that changeset selected, copy the link, open it in a second tab. Expect the
   review page's *Comments on this version* box → post "the price is wrong" → the page reloads with the note
   under "Reviewer".
4. Back in the editor → **Refresh** in the review panel. Expect two threads: the section one and the
   changeset-level note (`Whole version`).
5. Open **Decision trace**. Before approving: "No reviewer has decided on this changeset yet." and one
   blocker, *No reviewer has decided…*. Approve on the review page → **Refresh** in the editor → expect
   "Approved at revision `<8 hex>` — ready to promote." and **no** blocker.
6. Republish the changeset to preview (a second publish of an edited draft) → **Refresh**. Expect the
   headline "Approved, but the changeset was republished since — the approval is stale." and the blocker
   *The changeset was republished…*. This is D4's acceptance in one screen.
7. Promote the changeset. Expect the trace to show *Promoted to live* and the changeset state `promoted`;
   until §5.2 lands, the promoting step reads `unattributed` (that is the recorded gap, not a bug in the
   walk).
8. Resolve the section comment in the editor → it moves to `resolved` and `Reopen` appears; the reviewer's
   page shows it struck through as resolved.

Record: URL, screenshot, and the trace text at steps 5–7.
