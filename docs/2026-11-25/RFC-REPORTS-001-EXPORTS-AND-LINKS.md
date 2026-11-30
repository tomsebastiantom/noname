# RFC — REPORTS-001: exports, stored files and signed links

**Status:** **PARTIAL — the export object, its storage and its first consumer exist (2026-11-26):** `report_exports` +
`report_export_downloads` (`0028`), the CSV writer with all four §6 rules, the HMAC download link with row authority,
the `ObjectStorage` port with **R2**, filesystem and memory adapters (production without R2 is a boot failure), one
dataset (`forms.submissions`), `reports:read` / `reports:export`, and the **workflow `export` step**. **Remaining:**
three more datasets and two §8 rules (run-time permission check, gate-skip expiry shortening). The R2 adapter is not
live-verified in this environment (no credentials). Per-deliverable status in §2.2.
**Date:** 2026-11-25 (build status re-verified and updated 2026-11-26)
**Register:** [BUILD-STATUS §3.5](../2026-11-26/BUILD-STATUS.md) — this document is `PARTIAL` there, and the row and
§2.2 must agree
**Consumers:** [RFC-COMMS-005](RFC-COMMS-005-WORKFLOWS.md) (the `export` step), [RFC-FORM-003](../2026-11-23/RFC-FORM-003-FIELDS-CAPTURE-OPS.md) (export presets), commerce reporting, the operator's nightly "email me yesterday's orders"
**Depends on:** R2 (exists) · the one-minute scanner ([RFC-COMMS-003](../2026-11-23/RFC-COMMS-003-TIME.md)) · `notify()` ([RFC-COMMS-001](../2026-11-23/RFC-COMMS-001-FOUNDATION.md))
**Not a change to:** [RFC-WORKFLOW-001](RFC-WORKFLOW-001-EXECUTION-MODEL.md) or [RFC-WORKFLOW-002](RFC-WORKFLOW-002-RUNNER.md) — the workflow only orchestrates what this RFC owns (§8). The single thing it asks of the grammar is §8.1's `schedule` trigger, which [RFC-WORKFLOW-004](RFC-WORKFLOW-004-VOCABULARY.md) already refuses by name in `notYet`.

---

## 1. The decision

The platform can *query* data and can *send* messages. It cannot turn the first into a file and hand over
the second's payload. That gap is one capability, not two:

> **An export is an object with a row, a file and a lifetime — not a response.**
> One domain (`reports`) owns the row, the CSV writer and the signed link. The workflow step, the admin
> panel and the API are three surfaces over the same object, and emailing a link is a `send` step with a
> variable in it — no new transport, no attachment support.

Concretely, this RFC ships three primitives and one consumer:

| Primitive | What it is | Why it must be its own thing |
|---|---|---|
| **export** | `(dataset, filters, columns, format) → row + file` | a file outlives the request that made it |
| **stored file** | an object in R2 under `reports/{orgId}/…`, private, checksummed | storage exists as four single-purpose adapters; the one that serves files to a browser is a **public** bucket |
| **signed link** | an HMAC link we mint per read, revocable, expiring, logged | the provider's presigned URL cannot be revoked and cannot use our domain (§7) |
| consumer | workflow `export` step + `{{downloadUrl}}` in a template | one day of work **after** the three primitives exist |

The order matters and it is the whole point of writing this separately: **the file is the feature; the
workflow is the last mile.** Attempting the workflow first produces a cron job that queries production and
writes a CSV to a laptop.

## 2. What exists today (code-verified)

| Piece | Reality | Where |
|---|---|---|
| CSV export | **one, forms-only, synchronous**: builds the whole string in memory, 10 000-row cap, streamed in the response | `domains/forms/submissions.service.ts:285` |
| Truncation notice | the service returns `truncated`, and the route **drops it** — the download silently contains 10 000 rows | `domains/forms/routes.ts:189-199` |
| Object storage | **yes** — R2/S3 via `@aws-sdk/client-s3`, in **four** separate adapters (documents assets, collab chunks, tenant catalog bundles, analytics replay reads) | `domains/documents/assets/r2.ts`, `domains/collab/r2-automerge-chunk-store.ts`, `domains/tenant/adapters/r2.ts`, `domains/analytics/replay-storage.ts` |
| Private files served how | by **public** base URL (`R2_PUBLIC_URL`) — assets are meant to be public | `domains/documents/assets/r2.ts:105-117` |
| Signed / presigned URLs | **none anywhere.** `grep -r "getSignedUrl\|presign\|signedUrl"` → zero matches. RFC-FORM-003 specifies signed uploads; it is design, not code | — |
| Email attachments | **none** — `notify()` carries `subject`/`html`/`text`; `SendEmailInput` has no attachment field | `domains/notifications/ports.ts:10-23` |
| Scheduling | the one-minute scanner + a **code-defined** job list (4 jobs; a fifth, `workflows-resume`, arrives with the runner — dry-run by default) | `domains/schedules/definitions.ts` |
| Emailing a link | plain template variable — nothing special needed | `notify({ variables })` |
| Workflow `export` step | **not in the grammar.** The v1 grammar shipped 2026-11-26 ([RFC-WORKFLOW-004](RFC-WORKFLOW-004-VOCABULARY.md)): six steps, and `export` is neither a step type nor a `notYet` entry | `domains/workflows/document.ts` (`WORKFLOW_STEP_TYPES`) |

**The honest summary:** "nightly export of yesterday's orders, emailed as a link" is not configurable today
because two of its three pieces do not exist, and the third (CSV) exists as a special case inside forms with
a silent truncated-row defect.

### 2.1 What this is *not* fixing by accident

The forms endpoint stays. It is a synchronous convenience for an operator looking at one form, with a
different permission and a different lifetime. §13 lists "deleting it" as a non-goal, and P1 fixes its
dropped `truncated` flag because shipping a *second* export path while the first one lies about its
completeness would be indefensible.

### 2.2 Build status of this RFC, verified in the checkout (2026-11-26)

**The `reports` domain exists as of 2026-11-26.** The four mechanisms named below are why the first slice was a
day's work rather than a week's; they are reuse targets that were used, not foundation work still pending.

**Slice decisions worth recording (2026-11-26).** The export id is generated in the service, not the database, so
the storage key can be written before the row (`reports/{orgId}/{id}.csv`). Storage is behind `ObjectStorage`; a
filesystem adapter serves local dev and tests, and **the R2 adapter is the one production piece still missing** —
stated rather than implied, because a filesystem path in production would be a silent data-loss path. The link TTL
is 30 days and the row is re-checked on every download, so deleting an export revokes it immediately; links are never
single-use (mail scanners prefetch). A download is logged with an IP **hash**, never the address, matching the
forms rate-limit convention.

| Deliverable (§) | Status | Evidence | What is left |
|---|---|---|---|
| `reports` domain, `report_exports`, `report_export_downloads` (§4) | **BUILT** | `domains/reports/{schema,ports,service,routes,datasets,storage,token}.ts` + `0028`; a row records the resolved spec, row count, checksum and storage key | nothing in the object model |
| Object storage (§7.1) | **BUILT** | the `ObjectStorage` port (`put`/`getStream`/`delete`/`exists`) with **three** adapters behind it: **R2/S3 (private bucket, `reports/{orgId}/{id}.csv`)**, filesystem (dev/tests), memory (tests). `createReportsObjectStorage` **throws at boot in production when R2 is not configured** — a container-local path cannot quietly become the production export store | R2 is **not live-verified here** (this environment has no bucket credentials); the adapter and the production guard are unit-tested, and a deploy must exercise one export |
| CSV writer (§6) | **BUILT** | `server/src/platform/csv.ts` — every cell quoted, formula guard as a tab inside quotes, UTF-8 BOM, CRLF; the forms endpoint and `reports` both use it | XLSX (P5) |
| Signed link token (§7.3) | **BUILT** | `reports/token.ts`: `orgId.exportId.exp` + HMAC-SHA256, `timingSafeEqual`, 30-day TTL; **the row is checked on every download**, so delete revokes immediately | — |
| Download route + download audit (§7.3) | **BUILT** | `GET /api/reports/download/:token` (no session, token is the credential, never single-use) → streams the file, bounds `Cache-Control: no-store`, inserts a `report_export_downloads` row with an IP hash | — |
| Dataset registry (§5) | **PARTIAL** | one dataset: `forms.submissions` (closed filter set: `formId`, `status`; labels from the form revision; 10 000 cap) | `commerce.orders`, `audiences.members`, `comms.deliveries` |
| `reports:read` / `reports:export` (§10) | **BUILT** | two keys in `@noname/auth`; granted to `admin` (all) and `analyst` | ZITADEL project key sync at deploy (operational) |
| Workflow `export` step (§8) | **BUILT — the non-blocking form** | grammar `export { dataset, filters?, format? }`; facts `{exportId, downloadUrl, rowCount, expiresAt}`; handler injected by composition (the runner never imports reports); idempotency `{runId}:{stepId}`; 2 runner tests + 1 grammar test | **run-time permission check** of the dataset (needs an actor on the run) and the **gate-skip expiry shortening** (§8 rule 3) — both recorded, not implied |
| Tenant cron trigger (§8.1) | **SPEC-ONLY** | `trigger` is `z.strictObject({ event })`; `notYet` lists `schedule-trigger` and **names this RFC** | trigger variant, remove that `notYet` entry, scanner query |
| Attachments (§9) | **SPEC-ONLY** | `SendEmailInput` has no attachment field | the reference shape §9 fixes in advance |

**The dependency moved, not this RFC.** RFC-WORKFLOW-002 P1 (tables, `advance()`, the `workflows-resume`
scanner) is being built now. It makes no row above `BUILT`, but it turns §8's two rows from "needs an
engine" into "needs a schema entry and a query" — which is the whole claim of this document.

**Corrected while building the CSV slice (2026-11-26).** The row above said "10 000-row cap"; the code did
not have one. `exportCsv` called the paginated `submissions.list`, whose repository clamps at `MAX_LIMIT =
200`, so the endpoint exported **at most 200 rows** and computed `truncated = rows.length >= 10_000` —
always false. The file was silently short by up to 9 800 rows. The fix is a dedicated `exportRows` query
bounded by the export cap (never the page cap), `cap + 1` to distinguish "exactly the cap" from "over it",
and a 413 instead of a file. One more finding: `created_at` is still UTC ISO because **tenant settings have
no timezone field** (§6 wants the tenant's offset; that needs the setting first). The provenance half landed
the same day as the `reports` domain below — the export row, the checksum and the download log.

## 3. Why this is a new capability, and not a workflow feature

The temptation is to put `export` next to `send` in the workflow vocabulary and call it done. That fails on
three counts:

1. **A file must outlive a run.** A run is retained ~90 days (001 §7.2, recommended) and can be cancelled; a
   file delivered by email is downloaded the same day and the row is a liability after that. Different
   lifetime, different table.
2. **The admin panel needs it without a workflow.** "Export these submissions" is a button, not an
   automation. If it only exists as a step, the button has to invent a workflow to press itself.
3. **Storage is a platform concern with its own security story** — private keys, revocable links, PII
   classes, quota. None of that belongs in an execution engine, and putting it there means every future
   consumer inherits a runner dependency.

So: `reports` owns the object and the file; the runner owns the schedule. That is the same split the repo
already uses for `notifications` (delivery records) vs `machines` (when to send).

## 4. The object model

| Table | Columns | Notes |
|---|---|---|
| `report_exports` | `id, org_id, dataset, spec jsonb, format, status, row_count, byte_size, storage_key, checksum_sha256, requested_by, workflow_run_id, idempotency_key, expires_at, revoked_at, error, created_at, finished_at, deleted_at` | one row per file. `status` ∈ `queued \| running \| ready \| failed \| expired` |
| `report_export_downloads` | `id, export_id, org_id, actor_type, actor_id, ip_hash, user_agent, created_at` | append-only. This is the audit table attachments can never provide |

There is deliberately **no file table**: the object's identity is the `storage_key` on the row, so "where is
this file" and "may this file be downloaded" cannot disagree. Deleting sets `deleted_at` and removes the
object — "we no longer hold it" is provable while the row survives for the audit trail.

Rules:

- **`spec` is the whole answer to "what was in that email"** — dataset, filters, columns, timezone, locale,
  plus the resolved absolute time range. A relative range (`yesterday`) is resolved **at export time** and
  stored resolved, because "yesterday" at 02:00 on the 26th has exactly one meaning and it must not be
  recomputed later.
- `idempotency_key` is unique per org. A retried workflow step returns the existing row instead of writing a
  second file — the same discipline as `notify()`'s delivery idempotency.
- `checksum_sha256` is computed as the file is written, so a corrupted object is detectable without
  re-reading it.
- `workflow_run_id` is nullable and is the only coupling to the runner. Nothing in `reports` reads
  `workflow_runs`.
- **A row is never deleted by the expiry sweep**, only the object. Retention of the audit row follows the
  tenant audit policy (RFC-WORKFLOW-001 §7.2 for the run side).

**Domain check** ([DOMAIN-BOUNDARIES §4](../2026-11-14/DOMAIN-BOUNDARIES.md)): delete test — remove `reports`
and `notifications` still sends, `forms` still serves, `workflows` still runs (it loses one step type);
arrow test — `workflows → reports` (a step calls it), never the reverse; verb test — "exporting" is a noun
with a lifetime (an object), so it is a domain, not a capability inside `analytics`.

## 5. The spec: datasets are a registry, not a query language

**There is no user-written query.** The single most important decision in this RFC:

> A tenant chooses **which dataset** and **which filters that dataset allows**. It cannot write SQL, a
> filter expression it invented, or a column list that reaches outside the dataset's declared fields.

Reason: an export endpoint is a data-exfiltration primitive pointed at the tenant's own database. The
difference between "reports" and "a SQL console with a CSV button" is entirely the registry.

```ts
// domains/reports/datasets.ts — the entire attack surface, in one file, reviewable in one sitting
export type DatasetDefinition = {
  key: string;                       // "forms.submissions"
  title: string;
  permission: PermissionKey;         // enforced at create time AND at run time
  pii: "none" | "low" | "high";
  maxRows: number;                   // hard cap, per dataset
  filters: FilterSpec[];             // range, status, form_id … nothing else
  columns: ColumnSpec[];             // the only fields that can appear in the file
  rows(orgId, spec): AsyncIterable<Record<string, unknown>>;
};
```

| Dataset (v1) | Source | Permission | PII | Notes |
|---|---|---|---|---|
| `forms.submissions` | `forms.submissions.list` | `content:draft_write` (as today) | high | the existing CSV, now complete and auditable |
| `commerce.orders` | evidence records + order projection | `commerce:orders_view` | medium | "yesterday's orders" — the worked example |
| `audiences.members` | audiences membership | `tenant:manage` (as the admin panel) | high | one row per contact |
| `comms.deliveries` | `comms_deliveries` | `analytics:view` | medium | delivery + status timeline |
| `analytics.events` | ClickHouse | `analytics:view` | low | **v2** — the analytics store is a sink with at-least-once ingest; exporting it needs the caveat printed in the file |

Two properties worth stating because they are what stops this from becoming a BI product:

- `rows()` is an **async iterator over a keyset-paginated query**. The writer consumes it; nothing builds an
  array of everything. A 100 000-row export must not allocate 100 000 rows.
- A dataset that needs a join nobody has written is **not** a filter option. It is a new dataset, in a PR,
  with a permission and a PII class.

## 6. CSV, carefully

CSV looks trivial and is where exports go wrong in four specific ways. All four are decided here so they are
not discovered by a tenant:

| Trap | Decision |
|---|---|
| **Formula injection** | A cell beginning `=`, `+`, `-`, `@`, tab, CR or LF is escaped. OWASP's current guidance is explicit that the common `'` prefix **is not reliable in Excel** (Excel strips it on re-save), and that the Excel-resistant form is a **tab inside the quoted field**. Decision: quote every cell, and for cell values beginning with a formula character, write `"\t" + value` inside the quotes. Record the trade-off in the code comment: the tab becomes part of the data for a programmatic consumer, which is the correct trade for a file whose destination is a spreadsheet. |
| **Excel + UTF-8** | A UTF-8 BOM on the first bytes. Without it, Excel mis-decodes accented content on Windows — and "it opened mangled in Excel" is a support ticket we can pre-empt in one line. |
| **Timestamps** | ISO 8601 **with the tenant's offset** (`2026-11-25T02:00:00-05:00`), not UTC `Z` and not a locale format. The tenant asked for "yesterday"; the file must be readable as their yesterday. |
| **Silent truncation** | The file never silently drops rows. Above the dataset cap the export **fails** with a message naming the cap and how to narrow it (a range or a filter). A file with a hidden missing tail is worse than an error — and it is exactly the defect the existing forms endpoint ships today (§2). |

Also fixed by construction: RFC 4180 quoting (quotes doubled, CRLF), a header row from the column spec, and a
`generated_at`/`timezone` comment line only if we decide one is safe — **it is not**; a leading comment line
breaks most CSV parsers. The metadata goes in the filename and the export row instead.

**XLSX is not v1.** It needs a writer dependency (streaming rows, not a workbook in memory) and it is the
thing a tenant asks for *after* CSV works. The format is an adapter behind the same writer interface, so
adding it later touches one file (§12, P5).

## 7. Storage and the link

### 7.1 One storage port, not a fifth adapter

`reports` does not get its own R2 client. It defines the port it needs and the R2 adapter implements it:

```ts
// packages/shared/object-storage (or domains/reports/ports.ts if extraction is deferred)
export interface ObjectStorage {
  put(key: string, body: Readable | Buffer, contentType: string): Promise<void>;
  getStream(key: string): Promise<Readable>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}
```

The repo already has four near-identical adapters; a fifth written *before* the extraction is how the
duplication becomes permanent. P1 extracts the port and the R2 implementation, points `reports` at it, and
**deliberately leaves the other four alone** — rewriting them is a refactor with no user-visible benefit and
belongs in its own change. Stated so the reviewer is not surprised by the asymmetry.

Key layout: `reports/{orgId}/{exportId}.csv`. Private bucket, no `R2_PUBLIC_URL` path, no guessable object
name (the id is a UUID and the key is never derived from user input).

### 7.2 Why the link is ours, and not an R2 presigned URL

R2 exposes the S3 presign mechanism, and it is the obvious answer. It is the wrong one here, for reasons
that are properties of presigning itself:

| | R2 presigned URL | Our signed link (`GET /api/reports/download/:token`) |
|---|---|---|
| Max lifetime | **7 days** (1 s – 604 800 s); console caps at 12 h | whatever we choose (cap it at 30 days) |
| Revocation | none — valid until expiry, credentials cannot be recalled per link | row flag checked on every download |
| Host | **cannot use a custom domain** — it must be `*.r2.cloudflarestorage.com` | the tenant's own host |
| Audit | provider logs, no tenant-facing record | `report_export_downloads`, shown in the UI |
| Abuse signal | invisible | counts, IP hash, user agent, first/last download |

A branded, revocable, 30-day link is a product; a bucket hostname that cannot be recalled is not.

If the two-hop variant is ever wanted (our link verifies the row, then 302s to a five-minute presigned URL to
take the bytes off the API), it changes nothing above — it costs exactly one dependency, because
`@aws-sdk/s3-request-presigner` is not installed today. That is an optimisation to take if downloads ever
become expensive, not a prerequisite for P1.

### 7.3 The token

Reuse the exact pattern `notifications/unsubscribe-token.ts` already uses and tests: base64url
`payload.signature`, HMAC-SHA256, `timingSafeEqual`, `exp` in seconds, `null` on any malformed input, a
stable dev secret and a hard failure in production when the secret is missing.

One difference, and it is the whole point: the payload carries `{ orgId, exportId, exp }` and the
**download handler loads the row** and checks `revoked_at`, `deleted_at` and `status = 'ready'`. The
unsubscribe token is self-sufficient because unsubscribing is idempotent and harmless; a file download is
not, so the row is the authority and the token is only a claim about which row was intended.

- TTL: **24 h when emailed, 7 days for a manual export**, capped at 30 days, stored in `expires_at` so the
  UI can say when it dies.
- Tokens are **never single-use**. Email security scanners and link previews fetch URLs before the human
  does; a single-use link would be burnt by Outlook. Expiry + revocation + logging is the defensible
  combination.
- The route must be added to `PUBLIC_ROUTES` (`packages/workers/src/routes/public-routes.ts`) — it is
  reached from an email client with no session, exactly like the unsubscribe route already there. The
  allowlist entry is the deliberate act; the origin verifies the HMAC before any database read.
- A failed verification returns **403 with a plain sentence** ("This link has expired. Ask for a new
  one."), never a 500 and never a stack trace.

### 7.4 Retention and sweep

Files expire on a schedule (`report-export-sweep`, added to `schedules/definitions.ts` with
`dryRunDefault: true`, like every other schedule — a new job must not delete data merely by being deployed).
It deletes objects past `expires_at` and sets `deleted_at`; the row survives. Per-tenant storage quota is an
open decision (§14.4) because files are the one unbounded cost — the same lesson RFC-FORM-003 reached about
uploads.

## 8. The consumer: the workflow step

**Definition** — one new step type, no new engine concepts:

```json
{
  "name": "daily-orders",
  "trigger": { "schedule": "0 2 * * *", "timezone": "tenant" },
  "steps": [
    { "id": "export", "export": {
        "dataset": "commerce.orders",
        "range": { "relative": "yesterday" },
        "format": "csv",
        "link": { "ttl": { "hours": 24 } } } },
    { "id": "mail",   "send": { "trigger": "report.daily", "channel": "email",
                                "variables": { "downloadUrl": "$.steps.export.downloadUrl",
                                               "rowCount": "$.steps.export.rowCount" } } }
  ]
}
```

**What the step does:** calls `reports.export({ orgId, dataset, spec, requestedBy, workflowRunId,
idempotencyKey })`, waits for `ready` (inline below the row cap; parks the run above it, which the durable
driver already does for any step that returns without a result), and puts `{ exportId, downloadUrl,
rowCount, byteSize, expiresAt }` into `facts` so `send` can interpolate it.

**Four rules the step inherits, all of them already decided elsewhere:**

1. **Idempotent by step key** — a resumed run reuses the export row (`{run.id}:{step.id}`), so a retried send
   does not produce a second file or a second link.
2. **Run-time permission, not publish-time only** — the dataset's `permission` is checked when the export
   runs. A workflow published by an admin and later edited by an editor without `commerce:orders_view` must
   fail, not export on the admin's authority.
3. **A gate skip does not fail the run** — but the file still exists. Decision: when the `send` is skipped
   by the gate, the run records the skip **and** the export's `expires_at` is shortened to `now`, so an
   unsent PII file does not sit downloadable for a week. (Alternative — delete immediately — is §14.5.)
4. **Failed export fails the step**, and the run timeline carries the export id and the error, so "the 2am
   report did not arrive" is answerable.

One mechanical detail, because it is the kind of thing that gets discovered at 2am: `notify()`'s
`variables` is `Record<string, string>` (`domains/notifications/ports.ts:37-53`), so numeric facts
(`rowCount`, `byteSize`) must be stringified by the step before interpolation. The runner coerces to string;
it does not widen the comms contract for our convenience.

### 8.1 Tenant cron — the missing trigger

The shipped grammar refuses this **by name**. `capabilities.ts` lists `schedule-trigger` in `notYet` with the
reason *"v1 triggers on an event only. A tenant cron is a scheduler feature (RFC-REPORTS-001 §tenant cron)"* —
that entry points here, so this section is the specification that refusal refers to.

And it is a schema change, not a field someone slips in: `trigger` is
`z.strictObject({ event: z.string().regex(EVENT_NAME_RE) })` in `domains/workflows/document.ts`, so
`{ "schedule": "0 2 * * *", "timezone": "tenant" }` is rejected at publish until the variant exists there
and the `notYet` entry is removed in the same commit.

A daily report needs that trigger, and it must be a **tenant row** (`workflow_triggers`: pattern, timezone,
`next_run_at`), not a new entry in `schedules/definitions.ts` — that file is platform behaviour under review,
while a tenant's cron is *data executed by one platform schedule*, the same shape as a `wait` deadline. The
runner's own `workflows-resume` job (landing with P1) is the precedent: one platform schedule, many tenant
deadlines.

0.5 day in `workflows`, and the only thing in this RFC that touches the runner's surface: the scanner gains
one query (`triggers where next_run_at <= now()`). Until it exists there is no scheduled export at all —
which is why the workflow story is the last mile and not the first.

**If the workflow work lands first**, the export capability is still worth shipping on its own: the admin
"Export" button, the API, and the link are what make the nightly job possible at all.

## 9. Link or attachment — the recommendation, with the reason

Attachments are what an ops person asks for and what a deliverability engineer dreads. The comparison is
not close, and it is not about capability — every provider adapter we ship can carry an attachment:

| | Signed link | Attachment |
|---|---|---|
| Privacy | expires, revocable, per-recipient | forwarded forever, lives in every inbox and backup |
| Size | no practical limit | provider caps, base64 inflation, deliverability hit |
| Retries | regenerate the URL, not the file | resend the whole file |
| Audit | who downloaded, when | nothing |
| Cost | one object + one API stream | a copy in every mailbox, and in the queue |

**Decision: link first, attachment only on a paying requirement.** And when it comes, the shape is fixed in
advance so it is not designed badly under pressure:

- `SendEmailInput.attachments?: Array<{ filename, contentType, storageKey }>` — **references, not bytes**.
  RFC-COMMS-001's rule that a queue job carries an id and not a body applies with force here: a base64 CSV
  in a BullMQ payload is a memory and a log-retention problem.
- The worker resolves the storage key through the same `ObjectStorage` port and streams it to the provider.
- Attachments are limited to files this platform generated (`reports`) or a tenant uploaded under
  RFC-FORM-003's quota — never an arbitrary key, or the send path becomes a file-server.

## 10. Security and privacy

| Risk | Mitigation |
|---|---|
| **Export as exfiltration** | the dataset registry (§5); per-dataset `maxRows`; the dataset permission enforced at run time; every creation written to the audit stream |
| **CSV formula injection** | §6 — quoted cells, tab-prefixed formula characters, tested with `=1+2`, `@SUM(...)`, and an embedded separator |
| **Link leakage** | short TTL, revocation, download log; the UI shows "last downloaded" so a tenant can notice odd access |
| **Scanner prefetch** | links are multi-use, never single-use (§7.3) |
| **PII in files** | `pii` class per dataset; a `high` export requires the download log and appears in the audit stream; default TTL shorter for `high` |
| **Cross-tenant read** | every query is org-scoped at the repository, never by a filter the caller supplies; the storage key contains the org and is checked against the row |
| **Unbounded cost** | per-tenant export quota and a hard per-dataset row cap; a queued export that exceeds it fails with a message, not a timeout |
| **Stale file served after revocation** | `revoked_at`, `deleted_at` and `status` are checked on **every** download, not at mint time |

Audit events (tenant stream, readable with `audit:read`): `reports.export.created`,
`reports.export.completed`, `reports.export.downloaded`, `reports.export.revoked`,
`reports.export.deleted`.

Permissions: two new keys in `@noname/auth` — `REPORTS_READ` (`reports:read`) and `REPORTS_EXPORT`
(`reports:export`). The file header there is explicit that `PERMISSIONS` is **STABLE and changes via deploy
+ ZITADEL role key sync**, so adding them is a deploy step, not a code-only change; P1 must say so in its
PR description or the roles silently do not get the key.

## 11. Acceptance

The house bar from COMMS-000 applies: **if a person cannot do it in the product, the RFC is not done.**

1. An operator clicks **Export** on form submissions and sees a row in Reports with the row count, byte size
   and expiry — not a browser download of unknown completeness.
2. The same operator opens the emailed link in a **fresh browser profile with no session**, and gets the
   file.
3. That link returns the expired message after its TTL, and immediately after **Revoke**.
4. Downloading the link twice works twice, and Reports shows both downloads with a timestamp.
5. A nightly workflow (cron 02:00 → export yesterday's orders → email the link) produces exactly one file
   and one email after an API restart mid-run, and the run shows the `exportId`.
6. A workflow whose publisher lacks the dataset permission is **rejected at publish**, and a permission
   lost afterwards fails at run time with a message naming the permission.
7. A 50 000-row export completes in under 60 s with flat memory (no full-array materialisation), and a
   200 000-row request fails with a message naming the cap and the filter to narrow it.
8. A cell containing `=cmd|' /C calc'!A0` opens in Excel as **text**, and `Zoë` renders correctly.
9. Deleting an export removes the object (a direct GET of the key 404s) and keeps the audit row.
10. No route in `reports` can be made to read another org's row or key, asserted by a test that mints a token
    for org A and calls it with org B's id.

## 12. Phases and effort

| Phase | Scope | Days | Depends on |
|---|---|---|---|
| **P1** | shared `ObjectStorage` port + R2 adapter; `report_exports` + downloads table; CSV writer (all §6 rules, with tests); one dataset (`forms.submissions`); create/list/revoke/download routes; HMAC link; admin Reports panel; fix the forms `truncated` defect | 2–3 | — |
| **P2** | three more datasets; filters and ranges; tenant timezone/locale in the writer; queued path above 10 k rows + `{reports-export}` queue; `report-export-sweep` schedule; audit events | 2 | P1 |
| **P3** | workflow `export` step + `facts` binding + idempotency + run-time permission check | 1 | P1, RFC-WORKFLOW-002 |
| **P4** | workflow cron trigger (`workflow_triggers` + scanner query) | 0.5 | WORKFLOW-002 |
| **P5** | XLSX format adapter; attachments-as-references (§9) — **only on demand** | 2 + 2 | P1 |

**≈6–7 days for P1–P4**, of which the workflow story is 1.5. That ratio is the argument for this RFC's
framing: the engine work was never the missing piece.

The queue is separate (`{reports-export}`, bounded concurrency) for the reason RFC-COMMS-001 §5 gives for
the tx/bulk split: an export of 100 k rows must not delay a password reset or a broadcast.

## 13. Non-goals

- **A query surface.** No SQL, no user-authored filters, no arbitrary column selection outside the dataset
  spec (§5). This is the line between a report and a database console.
- **A BI tool.** No charts, pivots, saved dashboards, or scheduled *delivery* other than through a workflow.
- **XLSX in v1**, multi-sheet workbooks, formatting.
- **A general file store.** `reports` writes files it generated; uploads belong to RFC-FORM-003.
- **Deleting the forms CSV endpoint.** It stays; it is a synchronous slice of one dataset with its own
  permission, and P1 fixes its truncation defect rather than leaving two export paths that disagree.
- **Per-recipient personalised exports.** One file per export; a per-recipient file is a loop of exports and
  a different (expensive) product — say no until someone pays for it.
- **Attachments in v1** (§9).

## 14. Open decisions

1. **Link TTL defaults** — recommend 24 h when emailed, 7 days for a manual export, 30-day hard cap.
   **Taken 2026-11-26:** one 30-day TTL for every link (`REPORT_LINK_TTL_MS`); a per-purpose TTL is a config
   change when the workflow step needs 24 h, not a model change.
2. **Storage port extraction** — extract `ObjectStorage` now and leave the four existing adapters alone
   (recommended, §7.1), or add a fifth adapter and extract later. The second is cheaper today and wrong by
   the fourth month. **Taken:** the port exists with **R2/S3, filesystem and memory** adapters; `createReportsObjectStorage`
   refuses to boot in production without R2, so the filesystem path cannot become the production store. The four existing
   adapters are still untouched, as recommended.
3. **Where the UI lives** — one admin **Reports** panel (recommended: the thing that makes a nightly job
   discoverable), or an Export button on each dataset's page only.
4. **Per-tenant export quota** — recommend 2 GB stored / 100 exports a day, with the sweep as the release
   valve; a quota that is invisible until it bites is the failure RFC-FORM-003 already named.
5. **The gate-skip cleanup** — shorten `expires_at` to `now` (recommended: the file stays for the audit
   trail but is not downloadable), or delete the object immediately. **Still open:** the workflow `export` step
   shipped without gate-skip detection, so this rule is not enforced yet; it needs the runner to expose "this step's
   send was skipped" to the reports handler.
6. **Dataset ownership** — do datasets live in `reports` (recommended: one registry, one review) or does each
   domain export its own dataset definition (better locality, six places to check a permission)? One
   registry, because the permission table must be readable in one place.
7. **`analytics.events` exports** — the analytics store is a sink with at-least-once ingest, so an export of
   it can disagree with the admin numbers. Recommend v2, with a header line the operator can see about
   ingest delay — or not at all.

## 15. Risks

| Risk | Mitigation |
|---|---|
| The registry is bypassed "just this once" for a customer | the dataset is the permission and the cap; a bespoke export is a new dataset in a PR |
| Files accumulate and cost money quietly | sweep + quota + a visible storage number (§14.4) |
| The link becomes a bearer token pasted into a public Slack | short TTL, revocation, download log, and an expiry sentence in the email |
| Two CSV writers drift (forms' and reports') | forms' endpoint delegates to the same writer in P1; if it cannot, the difference is documented, not discovered |
| A workflow emails a PII file to the wrong audience | the gate applies to the `send` (COMMS-005 §3); the export is org-scoped; the run records the variables sent |
| `reports` becomes the analytics query layer | non-goal §13; datasets are typed iterators, not a query builder |

---

## Appendix — evidence

- CSV format and quoting rules: [RFC 4180](https://www.rfc-editor.org/rfc/rfc4180)
- CSV/formula injection, including the current note that the `'` prefix is unreliable in Excel and the
  tab-in-quoted-field mitigation: [OWASP CSV Injection](https://owasp.org/www-community/attacks/CSV_Injection)
- Presigned URL lifetime (max 7 days with SigV4; 12 h in the console): [AWS S3 presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)
- R2 presigned URLs (1 s – 7 days, cannot use custom domains, "treat as bearer tokens"): [Cloudflare R2 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)
- The token pattern this RFC reuses: `packages/server/src/domains/notifications/unsubscribe-token.ts`
  (+ its tests) and the public-route allowlist precedent in `packages/workers/src/routes/public-routes.ts`
- Storage already in the repo: `domains/documents/assets/r2.ts`, `domains/collab/r2-automerge-chunk-store.ts`,
  `domains/tenant/adapters/r2.ts`, `domains/analytics/replay-storage.ts`

### How §2.2 was verified (2026-11-26)

Run against the checkout, not remembered from the day the RFC was written:

| Claim | Check | Result |
|---|---|---|
| no reports code | `grep -r "report_exports\|REPORTS_READ\|ObjectStorage" packages` | 0 |
| no signed URLs | `grep -r "getSignedUrl\|presign\|signedUrl" packages` | 0 |
| four storage adapters | `grep -r "new S3Client" packages` | 4 |
| no presigner | `packages/server/package.json` → `@aws-sdk/client-s3`, `@aws-sdk/client-ses` | no `s3-request-presigner` |
| six steps, no `export` | `WORKFLOW_STEP_TYPES` in `domains/workflows/document.ts` | `send, wait, await, resolve, switch, end` |
| cron refused by name | `notYet` in `domains/workflows/capabilities.ts` | `schedule-trigger` → "…(RFC-REPORTS-001 §tenant cron)" |
| truncation still dropped | `domains/forms/routes.ts:189-199` | `const { csv }` only |
| no attachments | `domains/notifications/ports.ts:10-23` | no attachment field |
