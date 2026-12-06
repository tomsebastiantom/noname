# L19 — the five named B3 residuals: password gate, bulk tag, force-delete, settings PATCH, search index

**Date:** 2026-12-06 · **Lane:** L19 `b3-residuals` · **Base:** `cbdb791a` · **Branch:** `lane/L19` ·
**Workstream:** B3 (RFC-FORM-003b distribution & ops) — the five residuals
[L17 §8](../2026-12-05/L17-FORMS-OPS-RESIDUAL.md) named with owners.
**Status:** **DELIVERED (round 2)** — all five shipped, scoped gates green, parent-failing tests named in §5, wiring
request in §6, live walk scripted in §7. Round 1's standards review found three P1s and the spec/DDD review found a
**P0** (a gate bypass: the gate was evaluated against the client-named revision). §1.6–§1.8 name those mechanisms,
§2 D17–D23 record the fixes, and §5 quotes only numbers a saved log backs.
**Contract:** [AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) · **Plan:** [LANE-PLAN](../2026-12-04/LANE-PLAN.md) ·
**RFC:** [RFC-FORM-003](../2026-11-23/RFC-FORM-003-FIELDS-CAPTURE-OPS.md) §5.3, §6 · **Backlog:** B3

This is the decision record for the five items. Each section names the mechanism it fixes, the options that lost (with
the OSS precedent that makes the choice evidence rather than preference), the exact wiring the integration needs, and
the walk that verifies it.

---

## 1. Root cause, per item

### 1.1 A gated link could not be gated

**Mechanism.** RFC-FORM-003 §5.3 lists four close conditions — date, cap, password, pause — and the first, second and
fourth were built (L17). The third had no storage, no route and no surface: `FormSettings` had no password field, so a
"closed" form could be paused, capped or dated but never *restricted*. Anyone holding a forwarded `/f/<slug>` URL saw
every field, every setting and the submit button, because `render` served the frozen definition to any request that
named the slug.

**Why it existed.** The gate is the only close condition that is a **credential**, not a policy: the other three are
answers to "should this form accept responses", while a password is a secret, with storage, rotation, throttling and a
hash. L17 recorded it as a residual for exactly that reason ("a credential surface … belongs with the tenant/settings
domain, not with a form's field settings") and shipped the three policy conditions.

**Why this shape fixes it.** The secret is stored as a **scrypt digest** in the form settings (algorithm, salt, cost
parameters and derived key — `FormPasswordSecret`), never as text, and it is **frozen with the published revision** like
every other setting, so a draft edit is not a way to change what a visitor is asked for. A correct password buys a
short-lived (30 min) HMAC-signed token scoped to one org, one form **and one stored digest**; `render`/`submit`/
`savePartial` verify the claim and never the password, so the plaintext crosses the wire once and the token is what a
forwarded link cannot forge. The lock is **checked before the definition leaves the server**: a gated render answers
`closed: true, reason: "password"` with no field, no title and no setting in the payload, so a stranger learns only that
a password is required.

### 1.2 A submission had no label, so an operator's only grouping was a filter

**Mechanism.** RFC-FORM-003 §6 ("bulk operations: select → mark spam / delete / **add tag**") and §12 Q4 ("per
submission tags?") were open. `form_submissions` had no tag column, so "these 20 are follow-ups" was not expressible:
the operator used the status field (which changes lifecycle) or an export.

**Why it existed.** §12 Q4 left the *scope* undecided — is a tag a submission label or an audience/contact attribute? —
and L17 declined to invent storage the RFC had not decided. Meanwhile every other bulk action was built, so the gap was
one column and one action, not a feature.

**Why this shape fixes it.** A tag is a **label on the row**: `form_submissions.tags text[]`, canonical lowercase with
`-` for whitespace, deduplicated and sorted on write, bounded at 10 per row and per call, with a GIN index for the
"rows carrying X" query. It is deliberately *not* an audience attribute: the AUDIENCES domain owns contact attributes,
and a submission is not a contact (RFC-FORM-003 §5.2 rule 5 — a partial never enters an audience). `tag`/`untag` ride
the existing one-route bulk surface, so they inherit the per-id authorization, the batch bound, and the per-row audit
row. §12 Q4 is answered in §2 D2.

### 1.3 A settled row could be erased from a checkbox, or not at all

**Mechanism.** The bulk `delete` refused a paid row (`bulkRefusal`) with "archive it instead", and the single-row
`DELETE /api/forms/submissions/:id` had **no money guard at all**: two surfaces disagreeing about the same verb for the
same reason (L17 D11 fixed the tombstone/purge half of that disagreement and left this half). And when a deletion
*request* is lawful — the RFC's own acceptance list is "delete one person's data and prove the purge removed both" — the
platform had no way to honour it for a settled row, and no record of what it destroyed.

**Why it existed.** The guard was written where the checkbox is (the bulk bar) rather than where the verb is (the
delete), so the route that the admin's row action called could not inherit it. Forcing the delete was left to "the
settlement round" because removing a paid row deletes the amount and the currency a refund or an audit may need.

**Why this shape fixes it.** One rule on both surfaces: a paid or awaiting-payment row is refused unless `force: true`
(the bulk body's `force`, or `DELETE …?force=true`), and a forced delete writes **one audit row per row** carrying
`amountMinor`, `currency` and `force` beside `permanent` and the previous status. The row was the only other place those
numbers lived, so the trail becomes the record — which is the condition the commerce owner set for allowing the
operation at all. The refusal message now names the escape hatch ("or force the delete to record the settlement"), so an
operator who needs it does not conclude the platform cannot do it.

### 1.4 Saving one setting could revert another

**Mechanism.** `PUT /api/forms/:id` replaces the whole definition, including the whole `settings` map. The retention
panel therefore re-read the form immediately before writing it back (L17 D13) — a workaround that narrowed the lost
update window to the read/write gap but was still a whole-map write, and the password control would have had to do the
same.

**Why it existed.** The only settings write was the editor's, whose intent genuinely is "here is the definition I have
been editing". A panel that owns one key had no route of its own, so it borrowed the editor's.

**Why this shape fixes it.** `PATCH /api/forms/:id/settings` merges: only the supplied keys are written, an explicit
`null` removes one (RFC 7396 JSON Merge Patch), an absent key is untouched, and an unknown key is a 400 rather than a
silent no-op. `baseHash` is accepted when the client holds one (the digest of the definition it read), so a concurrent
definition save is still refused with `FORM_PATCH_STALE` (409) instead of reverted. The retention save and the password
save both use it, each sending exactly one key.

### 1.5 The search was a scan, and the index L17 specified could not have been read

**Mechanism.** `GET …/submissions?q=` built `exists (select 1 from jsonb_each_text(data) kv(k,v) where v ilike …)` per
term, which no index can serve: it is a set-returning probe per row of the form's window.

**Why it existed.** The predicate reads *values*, not the row's JSON text — deliberately, so searching "email" cannot
match every row of a form with an email question (L17 D1) — and no ordinary index covers "the values of a jsonb
object". L17 specified the fix as an ordered pair (generated column + GIN trigram, then the predicate) and could not
write a migration.

**Why this shape fixes it.** Migration `0055` adds `search_text text GENERATED ALWAYS AS
(form_submissions_search_text(data)) STORED` — a `string_agg(value … ORDER BY key)` over `jsonb_each_text`, i.e. exactly
the values the old clause extracted, in a deterministic order — plus a GIN trigram index over it. The adapter's clause
becomes `search_text ILIKE <pattern> ESCAPE '\'`. **Both halves in one change**: an index on an expression the predicate
does not reference is never read, which is why indexing `data::text` would have been a write cost with no read benefit.
The values-not-keys semantics are preserved by construction (`value` is aggregated; `key` is only the ordering), and
`search-index.test.ts` pins the pair so a later edit cannot index one thing and read another.

### 1.6 The gate was evaluated per revision, so a stale tab was a way around it

**Mechanism.** `submit` resolved the contract from the **client-named** `formVersion` (`definitionForVersion`) and then
read the gate from *that* revision's `settings.password`. Publish a gated `r2`, keep a tab that loaded `r1` (ungated),
and the tab sends `formVersion: 1`: the pinned contract has no password, `accessAllowed` is true, and the row is
written. The same held for `savePartial`. This was a **bypass**, not a preference, and it made walk step 3's assertion
false: the tab that skipped the gate was not the tab that was refused.

**Why it existed.** The password was implemented beside the other §5.3 *close conditions* (`closeAt`, `closeAfter`),
which are checked against live facts (the clock, the row count) but are **frozen into the revision** the respondent
sees. Reading a credential from the same place as a frozen display setting conflated two different things: what the
visitor was shown, and what the form requires *now*.

**Why this shape fixes it.** The gate is a property of the **form**: `submit`/`savePartial` read the secret from both
the pinned revision *and* the current published revision (`publishedGate`), and **either one** requiring a token is
enough. The current revision is read from the snapshot, never the live draft, so an unpublished password cannot gate a
form the operator has not published. `render` is unchanged by this (it already serves the current published revision),
and the token is revision-agnostic — it names the org, the form and the digest, not a version — so unlocking at `r2`
legitimately accepts answers validated against `r1`.

### 1.7 The settlement's evidence was written after the thing it describes

**Mechanism.** Round 1 wrote the bulk delete's audit row **after** `removeSubmission` had removed the row and its files,
and swallowed a sink failure with `noteSwallowed`. The amount and the currency exist nowhere else once the row is gone,
so a crash or a sink outage between the two steps destroyed exactly the evidence the forced delete exists to preserve.

**Why it existed.** Every other bulk action is reversible (spam, archive and the labels all leave a row that can be
described after the write), and the audit was written in one place for all of them — a shape that is correct for a state
change and wrong for a destructive one.

**Why this shape fixes it.** A **delete is audited before it is performed**: the intent row goes in first, and a sink
that refuses means nothing is removed (`skipped` with a named reason; a forced delete with **no sink wired at all** is
refused outright, because erasing a settlement record with nowhere to record it is the defect the flag exists to
prevent). The single-row `DELETE` had the same defect *and* no audit row at all: it now takes the actor from the route
and writes the same metadata, in the same order. The reversible actions keep the after-write audit, where the row is
still there to describe.

### 1.8 The census could be blinded by a comment, so the ratchet protected half a file

**Mechanism.** `route-contracts.ts` stripped block comments **before** line comments. A `/*` inside a line comment — in
this lane's case a doc sentence quoting `POST /api/capabilities/*` — therefore opened a block that ran to the next `*/`
and deleted every route and responder in between. `domains/forms/http/routes.ts` was counted as 11 routes / 9
responders / 9 parsed instead of 18/17/17, so eight responders were invisible and `CONTRACTED_DOMAINS` was protecting
nine of seventeen.

**Why it existed.** The stripper's order read as cosmetic; it is not, because the two comment forms nest asymmetrically
(a line comment can hide an opener, and a block comment can hide a closer). The census is deliberately lexical (no
parser is installable in this checkout), so the text pass *is* the analysis.

**Why this shape fixes it.** Line comments are stripped first (a line comment cannot hide a `*/`), the offending comment
spells the path with an ellipsis, and the snapshot is regenerated with the corrected numbers. `route-census.test.ts`
pins this file's counts at 18/17/17, so the same blindness cannot reappear silently.

## 2. Decisions

| # | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| D1 | How the gate's secret is stored | (a) plaintext in form settings; (b) a signed-cookie-only gate with the password in an env var; (c) a salted **hash** in form settings, algorithm + cost parameters beside the digest. OSS: Keycloak stores resource/client secrets hashed with a per-instance salt; Spring Security's `DelegatingPasswordEncoder` writes `{id}hash` so the algorithm travels with the value; Rails' `has_secure_password` stores bcrypt only. | **(c)** | (a) is a credential in a document every admin screen reads and every publish freezes into a snapshot. (b) makes one password per deployment — not a tenant setting, and not rotatable per form. (c) is the only shape where the stored value cannot be reversed, and carrying the parameters is what lets a deployment raise the cost without invalidating existing gates. `scrypt` from `node:crypto` because it needs no native dependency and the RFC asks for no external credential service. | Swallow the algorithm check and store `{algorithm:"argon2id",…}`; the verifier is the only reader. The shape stays. |
| D2 | What a tag is (RFC §12 Q4) | (a) a submissions label (`tags` on the row); (b) an audience/contact attribute; (c) a saved filter. OSS: GitHub labels are per issue/PR (the row), not per user; Jotform's "submission tags" are per response; Airtable's are per record. | **(a)** | The operator's sentence ("mark these 20 follow-ups") is about responses, and (b) would put a submission's label on a *contact* that a partial may not even have (RFC-FORM-003 §5.2 rule 5). (c) cannot be seen on the row it describes. Jotform/Airtable/GitHub all label the row. §12 Q4 is answered: a tag is a submission label, not a contact attribute. | Drop the column and the two actions; the API keeps the enum values and 400s on them. |
| D3 | How a tag is stored | (a) a join table `submission_tags`; (b) a `jsonb` array; (c) `text[]` with a GIN index. OSS: Postgres' own docs recommend `text[]` for small, per-row label sets; GitHub's label join is relational because labels are first-class objects with colour/description. | **(c)** | (a) buys relations we do not need (a label has no identity beyond its name here) and costs a join on every list read. (b) cannot use `@> ARRAY[…]` with an index worth having, and normalising a jsonb array in SQL is uglier than `unnest`. (c) is one column, one index, and the containment query the filter uses. | Migrate to a join table if labels ever gain identity; the API's shape (array of strings) does not change. |
| D4 | How bulk tagging is authorized | (a) one `UPDATE … WHERE id = ANY(ids)`, like spam/archive; (b) per-row with the same per-id check the other actions run. OSS: Stripe refuses some bulk refunds per object with a per-object reason; the existing L17 bulk path is per-row. | **(b)** | The selection crosses forms and tenants in a hand-built request, and a batch `UPDATE` scoped only by org would label another form's rows silently. Per-row keeps the reason-per-id contract (a partial batch is never silent) and inherits the audit-row-per-row rule. The cost is N updates for at most 100 ids, which is the same order as the existing archive/delete actions. | Batch the SQL once the selection is proven homogeneous; the outcome shape stays. |
| D5 | What a forced delete records | (a) an audit row with the action only; (b) the amount and currency on the row's tombstone; (c) `amountMinor`, `currency`, `force` and the previous status in the **audit metadata**. OSS: Stripe's dashboard keeps a per-object event with the amount for a refund/delete; accounting systems never delete a settled row without a compensating entry. | **(c)** | (b) keeps the money on a row that is about to be deleted — the wrong side of the transaction. The audit chain is append-only and already the record of "who did what"; putting the settlement there is what makes the escape hatch auditable rather than merely possible. | Delete the metadata fields; the row still audits the action and the flag. |
| D6 | Where the gift of `force` is expressed | (a) a checkbox on the bulk bar only; (b) `?force=true` on the route only; (c) both, with one rule on both surfaces. OSS: Stripe refuses with a per-object reason *and* has an explicit force-style parameter (`force` on some delete APIs, e.g. Kubernetes' `--force --grace-period=0`); two surfaces disagreeing is a known defect class. | **(c)** | L19's own root cause 1.3 was the two surfaces disagreeing. One predicate (`bulkRefusal`) is now read by the bulk action and by `remove()`, so a paid row cannot be deleted from one surface and refused from the other. | Point the row action at the bulk action again; the guard stays in one place. |
| D7 | The settings `PATCH` merge semantics | (a) shallow merge, `null` ignored; (b) RFC 7396 JSON Merge Patch (`null` deletes, unknown keys are 400); (c) a per-setting sub-resource (`PUT …/settings/retentionDays`). OSS: RFC 7396 is the IETF's merge-patch; Kubernetes uses strategic merge patch (per-field); Stripe uses per-field POST bodies. | **(b)** | (a) cannot express "remove the retention window", which is the panel's empty state. (c) is a route per setting and a new descriptor for each. (b) is one route, one rule, standardised, and its `null` convention is exactly the "inherit the default" the panel needs. Unknown keys are refused (`z.strictObject`) because a typo that silently saves nothing is worse than a 400. | Accept `null` as a no-op; the client sends an empty patch to clear instead. |
| D8 | What a `baseHash` on the settings patch means | (a) optional and advisory; (b) required; (c) optional, compared at write time against the **redacted** definition. OSS: Kubernetes' `resourceVersion` is required for a concurrent-safe write; REST's `If-Match` is optional. | **(c)** | Required would break every caller that does not hold a definition (a script, a first save). Comparing against the *redacted* projection is load-bearing: the client never receives the password hash, so hashing the raw row would make every save of a protected form report "stale" — the redaction and the digest are one rule (`redactDefinition`). | Compare against the raw definition; protected forms then need a re-read before every save. |
| D9 | Where the gate's proof lives | (a) the capability input carries the token (one field); (b) the capability transport forwards request cookies; (c) a second public prefix per form. OSS: Keycloak's form-password flow sets an HttpOnly session cookie; NextAuth passes a session token in a header to the server. | **(a) + a cookie** | The gate's route sets the short-lived HttpOnly cookie (the requirement, and the browser's durable copy), and answers the same token in the body because **`CapabilityContext` exposes no cookie jar** — a capability handler cannot read a cookie, and `capabilities/**` is not this lane's. The token is the same value in both places, verified by one function, and the cookie is load-bearing for the resume path (`POST …/password` with no body re-declares an existing cookie's session). The follow-up — add `cookies` to `CapabilityContext` and drop the body field — is named in §9. | Drop the body field once (b) exists; the route, the token and the verification are unchanged. |
| D10 | What a gate refusal is in the render result | (a) a new top-level branch (`passwordRequired`); (b) `closed: true` with a new `reason: "password"`; (c) a 401 from the capability. OSS: HTTP 401/403 is the status answer; the SPA needs a *page*, and the repo's existing closed page is `closed + reason` (L17 D8). | **(b)** | (c) makes the client throw and lose the operator's sentence, and the RFC groups the password with the close conditions ("each of these already exists as a status check; this section makes them operator-facing settings and gives them a closed page"). (b) reuses the page slot, the client branch and the `data-close-reason` attribute the walk asserts, and keeps the payload empty of the contract. The surface renders a password form where a closed page renders a sentence. | Render the gate as a sentence with a separate form below it; the branch stays. |
| D11 | Whether a closed/archived form asks for the password | (a) gate first, then the close condition; (b) close conditions first, then the gate. OSS: GitHub serves 404 before auth for a private repo it does not want to confirm; most admin gates authenticate before revealing whether a resource exists. | **(b)** | A closed form reveals nothing, so asking for a password to read "the workshop is full" is theatre — and it costs a visitor the effort of a secret for no content. The archived/capped page is public information about a *closed* thing; the gate protects the *open* thing. Recorded because it is a conscious choice, not an oversight. | Swap the order; the gate page's message stops the leak of the operator's closed message. |
| D12 | How the gate's attempts are throttled | (a) not at all (the hash is the defence); (b) per process memory; (c) the existing fixed-window counter, per form per address. OSS: Keycloak has a per-user brute-force lockout; OWASP's guidance is an account/IP rate limit on any online verifier. | **(c)** | A digest only makes an **offline** attack expensive; it does nothing about a public route. (b) is per replica and resets on deploy. (c) is the counter the submit and partial paths already use, so one composition passes it once, and the bucket is per form per address so one visitor's mistakes do not lock the form for everyone. | Raise the limit; the bucket key is unchanged. |
| D13 | What the search index is | (a) index `data::text`, keep the predicate; (b) `to_tsvector` + `@@` full text; (c) a STORED generated column over the same values + GIN trigram, and read it. OSS: Postgres' documented path for substring search is `pg_trgm` with a GIN index; `tsvector` is the documented path for *word* search (stemmed, language-configured). | **(c)** | (a) is never read (the planner cannot use an index on an expression the predicate does not reference) — the mistake the L17 handoff §5.3 named and rejected. (b) changes semantics: "ada" would stop finding "adagio", which is a product change, and needs a language per tenant. (c) keeps the substring behaviour exactly and is the index that behaviour can use. | Drop the column and index; the predicate reverts with them (one adapter line). |
| D17 | Which revision's gate a write is checked against | (a) the revision the client names (round 1 — a bypass); (b) only the current published revision; (c) **both**, either gating the request. OSS: Keycloak gates the realm/client *resource*, not the session's copy of it; HTTP `If-Match` shows why a version alone is not an authorization. | **(c)** | (a) is the P0: a tab loaded before the gate submits without it. (b) would keep refusing in-flight respondents after the operator *removed* the gate, and would judge answers by a gate they were never shown. (c) closes the bypass and keeps "answers are judged by the contract they saw" — the token is revision-agnostic. | Check only the pinned revision; the bypass returns. |
| D18 | When a delete's audit row is written | (a) after the delete, as every other bulk action does; (b) before it, and refuse the delete if the sink refuses. OSS: write-ahead logging, Stripe's event-first model — the intent is durable before the effect. | **(b)** | The row and its files are the only other place a settlement's amount and currency exist, so an after-the-fact write can be lost by exactly the failure it describes. Reversible actions stay after-write (their row still exists). A **forced** delete with no sink wired is refused outright. | Write after the delete; the trail is best-effort again. |
| D19 | How a re-declared session behaves | (a) re-mint with a fresh 30 minutes (round 1 — a leaked token could be kept alive forever); (b) re-issue the **same deadline**; (c) no cookie at all. OSS: OAuth refresh-token rotation caps the absolute lifetime (`refresh_token_expires_in`); a pure sliding window is the known anti-pattern. | **(b)** | The window must be absolute from the moment the password was given: (a) turns a leaked cookie into a permanent session with one request every 29 minutes. `signFormAccessToken` accepts an explicit `expiresAt`, and the route's `Max-Age` is the remaining time. Refresh is still unthrottled *by design*: it verifies an HMAC, it does not compare a password, so there is no guess to bound. | Re-mint with the full TTL; the exposure returns. |
| D20 | What the access token is bound to | (a) org + form (round 1 — a rotated password left old cookies valid for their whole TTL); (b) org + form + a **fingerprint of the stored digest**. OSS: session revocation on password change is table stakes (Keycloak "revoke sessions", Rails `reset_session`). | **(b)** | Rotating the password because a link leaked must take effect immediately, not in thirty minutes. The fingerprint is a hash of the hash (reveals nothing), rides inside the HMAC-signed payload, and also stops a token minted over a hand-edited row from opening it. | Drop the claim; rotation needs a deploy-level session purge. |
| D21 | How the dev database gets the schema | (a) `db:push` (what the README and the `noname-dev` skill said); (b) `db:migrate`; (c) both. OSS: drizzle's guidance is migrations for anything a generated column, function or trigger touches; `push` is a prototyping tool. | **(b)**, with the column declared in the ORM | (a) cannot express a generated column over a SQL function: it created no `search_text` (a `?q=` that 500s) and on a migrated database it would **drop** it. Declaring the column in drizzle (`generatedAlwaysAs`) stops push from dropping it and makes a push on a function-less database fail loudly at DDL time; the documented path is `db:migrate` (README + skill; `docs/2026-10-24/DATABASE-MIGRATIONS.md` already said so). | Revert the README line; push breaks search silently again. |
| D22 | Whether tags supersede RFC §12 Q4 | (a) "Q4 asked a different question" (round 1's wording — wrong: Q4 recommends **deferring** tags); (b) record a deliberate **supersession** by the B3 owner. | **(b)** | §12 Q4 recommends deferring ("`ending` + status + filters cover v1"); this lane is the ops round it was deferred to, and §6 lists "add tag" as a bulk operation — the two sections disagree, and the operator's workload decides. Recorded as a supersession of Q4's recommendation, with the scope it implies (a submission label, not a contact attribute). | Revert the column; the API keeps the enum and 400s on it. |
| D23 | What a settings patch merge means for a nested object | (a) recursive merge; (b) RFC 7396's one-level merge (a supplied object replaces). OSS: RFC 7396 §1 states the merge is not recursive, with `null` as the only deletion operator. | **(b)** | (a) cannot express "remove the notice, keep the toggle", and would make a panel's "send the object I have" save silently merge with a stale copy. The consequence is named rather than discovered: a nested `null` deletes the **key**, not a member (`partialCapture: null` removes the object). Pinned by a test. | Deep-merge; clients would need a per-member delete syntax the RFC does not define. |

---

## 3. What shipped

### 3.1 Contracts (`packages/contracts/src/forms.ts`)

- `FORM_PASSWORD_MIN_LENGTH` (8) / `FORM_PASSWORD_MAX_LENGTH` (200) — the wire bound, imported by the route and both
  client surfaces so the four places cannot disagree.
- `formSettingsSchema.passwordProtected` — the **read projection**: whether a gate exists, never the credential.
- `formSettingsPatchSchema` (all setting keys, nullable, `z.strictObject`) and `formSettingsPatchInputSchema` (+
  `baseHash`), derived from `formSettingsSchema.shape` so a later setting cannot be un-patchable (asserted in the test).
- `formPasswordUnlockInputSchema` / `formPasswordUnlockResultSchema` (`{unlocked, accessToken, expiresAt}`).
- `renderFormResultSchema`'s closed branch now carries `reason: closeAfter | archived | password`.
- `submissionTagSchema`, `SUBMISSION_TAG_MAX_LENGTH` (40), `SUBMISSION_TAGS_MAX` (10), `normalizeSubmissionTag`.
- `formSubmissionRowSchema.tags` (required; an untagged row is `[]`).
- `formSubmissionBulkActionSchema` += `tag` / `untag`; the bulk input += `tags` / `force`, with a refinement that
  refuses tags on the lifecycle actions and `force` anywhere but a delete.
- Route descriptors: `patchSettings` (PATCH `/api/forms/:formId/settings`), `unlockPassword` (POST
  `/api/forms/public/:slug/password`); `deleteSubmission.response` corrected to `formSubmissionRowSchema` (it answered
  `z.object({})`, which no client could parse).

### 3.2 documents (`packages/documents/src/forms.ts`)

- `FormPasswordSecret` (+ `PASSWORD_SECRET_BOUNDS`): `{algorithm:"scrypt", salt, hash, n, r, p, keylen}`, base64, with
  `isFormPasswordSecret` used by the storage gate.
- `FormSettings.password` (the hash) and `FormSettings.passwordProtected` (the projection; never stored).
- `validateFormDefinition` refuses a plaintext `settings.password` by name (`invalid_password_secret`) — the "never
  plaintext" rule enforced where a document is written, not only where the route is.

### 3.3 Server (`packages/server/src/domains/forms/**`)

- `password.ts` — `hashFormPassword` (scrypt, 16-byte random salt, 32-byte key, parameters stored beside the digest),
  `verifyFormPassword` (constant-time, **fail-closed** on an unsupported algorithm/malformed digest/refused parameters),
  `formAccessSatisfied` (no gate → yes; gate + no token → no), `formAccessCookie` (HttpOnly, SameSite=Lax, Path=/,
  Max-Age=1800, Secure outside dev), `formAccessCookieName(slug)`, `readCookie`.
- `tokens.ts` — `signFormAccessToken` / `verifyFormAccessToken`: the same HMAC scheme and secret as the capture links,
  one claim (`kind:"form-access"`, orgId, formId, exp), 30 minutes, scope-checked and never throwing on user input.
- `tags.ts` — `normalizeTags` / `requireTags` (named 400 per impossible tag) / `tagsOverflow`.
- `ports.ts` — `SubmissionDTO.tags`, `NewSubmissionInput.tags`, `SubmissionListFilters.tag`,
  `FormSubmissionsRepository.tag`, `SubmissionBulkAction` += tag/untag, `SubmissionBulkInput`, `BulkRefusalOptions`,
  `FormsService.patchSettings`.
- `schema.ts` — `form_submissions.tags text[] NOT NULL DEFAULT '{}'` + GIN index.
- `service.ts` — `redactDefinition` (one projection, used by the admin DTO, `resolvePublished`, the public render and
  `resume`), `withStoredPassword` (a definition save cannot drop or set the gate), the `baseHash` comparison over the
  redacted definition, and `patchSettings` (RFC 7396 merge, `password` hashed on the way in, `passwordProtected`
  ignored).
- `submissions.service.ts` — the gate in `render`/`submit`/`savePartial` (`FORM_PASSWORD_REQUIRED`, 403),
  `unlockWithPassword` (verify + throttle + mint), `resumeAccess` (re-mint from a live token), the bulk label actions
  (per-row, bounded, audited), the `force` decision on both delete surfaces, the settlement metadata, and the `tag`
  list filter.
- `adapters/postgres.ts` — the `search_text ILIKE` predicate, the `tags @> ARRAY[…]` filter, atomic `tag()`
  (`add` unions/sorts, `remove` subtracts), `tags` on insert and in the DTO.
- `http/routes.ts` — every responder parsed against a contract (the file was 0/9; it is now 12/12, and the domain is
  added to `CONTRACTED_DOMAINS`), the public password route, the settings PATCH, `?force=true` on the single-row delete,
  `?tag=` on the list, and `formRowWire`/`formRowsWire` projections (the `updatedAt` Date would otherwise 500 the form
  routes exactly as the submission `Date` did in L17).
- `capabilities.ts` / `capture-capabilities.ts` — `accessToken` on `forms.render`, `forms.submit`, `forms.partial`.
- `drizzle/0055_l19_forms_ops.sql` — the tags column + GIN index, then `pg_trgm`, the search function, the generated
  column and its trigram index; one journal entry.

### 3.4 Client

- `core/components/forms/FormPasswordGate.tsx` — the gate: a masked input (`autoComplete="current-password"`), a submit
  disabled while empty/in flight, the length bound shown before the request, and the server's sentence verbatim.
- `core/components/forms/bulk-tags-model.ts` — `parseTagInput` (the contract's normaliser, so the preview and the stored
  label are the same value) and `bulkOutcomeLabel` ("2 tagged", not "2 changed").
- `core/components/forms/SubmissionBulkBar.tsx` — Tag/Untag with their own input and refusal, and the **include paid
  responses** checkbox that turns the delete into the settlement decision (the confirm text then says what the audit
  will record).
- `core/forms-api.ts` — `unlockFormPassword(slug, password?)` through the contract's route table (no `/api/` literal),
  `accessToken` on render/submit/partial.
- `core/actions/forms.ts` — `loadPublicForm` handles the gate branch (render → cookie-resume → gate page) and
  `unlockForm` writes the token; `submitForm` carries it; a gate that expires mid-form is `reloadRequired`.
- `core/components/FormBlock.tsx` — renders the gate where the closed page would be, and reloads **once per token**.
- `core/actions/forms-admin.ts` — `saveFormRetentionAdmin` and the new `saveFormPasswordAdmin` on the settings PATCH
  (one key + `baseHash`), `bulkFormSubmissionsAdmin` with `tags`/`force`.
- `admin/components/forms/FormsAdmin.tsx` — the password control (set / remove, "publish to apply"), the tag filter,
  the tag chips in the table (clicking one filters by it), and the tag/force handlers.
- `core/forms-state.ts`, `core/admin-state.ts`, `core/components/forms/submission-filter.ts` — the access state, the
  password save state, and the tag in the one query builder.
- `packages/catalog/src/admin-actions.ts` — `saveFormPasswordAdmin` declared, and `bulkFormSubmissionsAdmin` widened to
  the five actions with `tags`/`force` (the catalogue ratchet test requires it; see §6.3).

### 3.5 Round 2 — what the reviews changed

- **P0, the gate is the form's** (`submissions.service.ts`): `publishedGate` reads the gate from the current published
  revision and `accessAllowed` requires a token when **either** the pinned or the published revision is gated; one extra
  document read on the submit/partial path. Tests: "a stale tab cannot outlive the gate" (submit and partial, plus the
  token-accepted case).
- **P1, the audit is written before the delete** (`bulk` and `remove`): a sink failure refuses the row
  (`skipped: "the audit trail refused the delete — nothing was removed"`), a forced delete with no sink is refused
  outright, and the reversible actions keep their after-write audit. The single-row `remove` now takes
  `actor` and writes the same metadata the bulk action does. Tests: "audit before delete" (3) + the route case.
- **P1, `verifyFormPassword` calls the shape guard** (`isFormPasswordSecret`, exported from `@noname/documents`): the
  `keylen: 0` digest that made `timingSafeEqual` compare two empty buffers — true for any candidate — is refused before
  the derivation. Tests: "closes a gate whose stored secret cannot be verified".
- **P1, the dev schema path** is `db:migrate` (README, `skills/noname-dev`, D21) and `search_text` is declared in
  `domains/forms/schema.ts` with `generatedAlwaysAs`, its 0055 snapshot patched to match (`drizzle-kit generate` reports
  "No schema changes").
- **P1, the settings patch is as strict as the definition save**: `formSettingsInputSchema` (one write shape, the bounds
  the `PUT` always had) is used by both routes, and the patch derives from it. The parity test refuses every bad value
  per key and fails if a write key has no sample.
- **P2s folded in**: the refusal names `force` and says "settled or awaiting payment"; the money guard tests the payment
  **reference** rather than only the status; the resume endpoint re-issues without extending (D19) and refresh is
  unthrottled by design; the token is bound to the digest fingerprint (D20); the anonymous throttle bucket is 20× looser
  so one stranger cannot lock a form; the cookie name is sanitised and the route refuses a non-slug before interpolating
  it, `Secure` follows the request origin, and the unlock response is `no-store`; a credential change writes an audit row
  (never the value); settings refusals name the key and the rule (`namedBody`); the tag sort is `COLLATE "C"` so JS and
  SQL agree; the catalogue uses the contract's constants and runs the same refinement; the gate clears a sent attempt
  (`password-model`); the client resume only treats `FORM_PASSWORD_REQUIRED` as "no cookie"; `forms-state.ts`'s false
  `sessionStorage` claim is gone; the census is fixed and pinned (§1.8); the migration's comment bytes are clean UTF-8;
  two misleading test names are corrected; and the evidence arithmetic is corrected in §5.

---

## 4. The product decision: force-delete with settlement

Written out because it is a product decision, not an implementation detail (LANE-PLAN §4: the record is the
deliverable).

- **Default:** a submission whose money has settled (`paid`) or is being collected (`awaiting_payment`) is **refused**
  for deletion, on both the bulk bar and the single-row route, with a reason that names the alternative (archive) and
  the escape hatch (force).
- **Escape hatch:** `force: true` deletes it, and the audit row records `amountMinor`, `currency`, `force: true` and the
  previous status — because the row is the only other place those numbers exist.
- **Why an operator needs it:** a data-deletion request (GDPR erasure, a customer's "remove my data") does not stop
  being lawful because the row was paid, and the platform must be able to honour it. Refusing outright would make the
  platform an obstacle to a legal obligation; allowing it silently would destroy the settlement record.
- **Who decides:** the operator, per row, with the checkbox that states "include paid responses" — never a default, and
  never implied by a selection.
- **What is *not* decided here:** a refund. This is deletion of the submission, not of the payment; the commerce
  domain's refund path is untouched, and the audit row is what lets a refund or a reconciliation refer to a deleted
  row.

---

## 5. Tests that fail on `cbdb791a` (named)

Verified the way L17 did it: the lane's **source** files were replaced with the base bytes (`git show cbdb791a:<path>`,
`git hash-object`-verified) and the lane's new modules removed, the tests were run against that tree, and the tree was
restored (verified: `git status` identical, and the scoped suite green afterwards). Two runs were made, and **the
numbers below quote the saved log exactly**; round 1's hand-off mixed the two runs' counts (it paired the six-file run's
failures with the seven-file run's passes), which is corrected here:

- **Six files, saved log** (`.dsh/scratch/l19-base-failures.txt`): **40 failed / 28 passed (68)**.
- **Same base tree with `http/routes.test.ts` added**: 55 failed / 65 passed (120) — of which the routes file is
  **15 of 52**.
- Three further files cannot even load on base, because the module under test does not exist
  (`password.test.ts`, `FormPasswordGate.test.tsx`, `bulk-tags-model.test.ts`, plus `password-model.test.ts`).
- *(A separate reviewer re-run reports 42/57; the difference is the file set, not the tree. The log is the record.)*

Per file:

| Test file | Failing cases (count) | Why it fails on the parent |
|---|---|---|
| `submissions.password.test.ts` | 12 of 13 (round 1) | there is no gate: `render` serves the definition, `submit`/`savePartial` write without a token, `unlockWithPassword`/`resumeAccess` do not exist, and `settings.password` is not a setting. Round 2's "a stale tab cannot outlive the gate" also fails on base *and* on round 1 (the P0). |
| `password.test.ts` | whole file (cannot load) | `password.ts` does not exist |
| `submissions.tags.test.ts` | 10 of 10 | `form_submissions` has no `tags` column, `bulk` has no tag/untag action, the repository has no `tag()`, and the list has no `tag` filter |
| `settings-patch.test.ts` | 9 of 9 | there is no `patchSettings`: a one-key save is a whole-map `PUT`, so the merge, the `null` deletion, the stale-digest refusal and the password write all fail |
| `submissions.bulk.test.ts` (forced deletion + audit-before-delete) | 3 of 4 on base | `delete` refuses a paid row with no escape hatch, and `remove()` has no money guard at all. Round 2 adds "audit before delete" (3) and the single-row audit case, which fail on base *and* on round 1. |
| `search-index.test.ts` | 5 of 5 | the migration does not exist, and the adapter still builds `jsonb_each_text` per term |
| `adapters/postgres.test.ts` | 3 of 6 | the SQL assertion names `search_text` (base builds `jsonb_each_text`), and the tag filter is new |
| `http/routes.test.ts` | 15 of 52 | no password route, no settings PATCH, no `?force`, no `?tag`, no tags on the row wire, and the form-row projection (`updatedAt`) that base would 500 |
| `contracts/src/forms.test.ts` | 12 of 25 (round 1) | no patch schema, no tag schema/`normalizeSubmissionTag`, no unlock schemas, no `password` reason, no `tags` on the row, no route descriptors. Round 2's parity/coverage test fails on base for the same reason. |
| `documents/src/forms.test.ts` | 3 of 4 | `isFormPasswordSecret` does not exist and a plaintext `settings.password` is not refused |
| `client/…/FormPasswordGate.test.tsx` | whole file (cannot load) | the component does not exist |
| `client/…/password-model.test.ts` | whole file (cannot load) | the module does not exist |
| `client/…/bulk-tags-model.test.ts` | whole file (cannot load) | the module does not exist |
| `client/core/forms-api.test.ts` | 3 of 9 | `unlockFormPassword` does not exist |
| `client/…/SubmissionBulkBar.test.tsx` | 3 of 8 | the bar has no tag controls and no forced-delete decision |
| `server/…/http/route-census.test.ts` | whole file (fails on base) | the census of this file was 10/9/0 at base, and the assertion pins 18/17/17 |

**The cases that pass on both are named too** (they pin behaviour that already worked, and are not claimed as evidence):
the ungated render in `submissions.password.test.ts`; `archive`/`delete` of an unpaid row; the escaping/term-bound cases
in the adapter that the predicate change does not touch; the contract cases that post-date neither; and the
`SubmissionBulkBar` cases that assert the pre-existing actions and the per-id outcome rendering.

---

## 6. Handoff

### 6.1 `/api/forms/public/:slug/password` must be admitted at the edge (owner: integrator — workers/edge)

The route exists, is contract-parsed, and works through the client dev server (which proxies `/api` to the origin).
The edge admits `POST /api/capabilities/*` without a JWT and **nothing else**, so a visitor's browser cannot reach it
in production until the route manifest knows it. One entry, in
`packages/workers/src/routes/route-manifest.ts`, beside the other public POST routes (the notification unsubscribe and
nango webhook blocks, ~line 250):

```ts
  // The form password gate (RFC-FORM-003 §5.3): a visitor has no account and the password is the credential. The
  // origin verifies it, rate-limits it per form per address and answers a short-lived signed token; the edge only
  // admits the path and forwards the tenant.
  {
    method: POST,
    pattern: /^\/api\/forms\/public\/[^/]+\/password$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
```

`orgFrom: "host"` is required: the route resolves the tenant from the host like every other public form path, and
`CapabilityContext`'s publishable-key path is not involved. Until this lands the gate is exercisable only on the dev
origin (and the live walk in §7 runs there); the **fail-closed** direction is the safe one — a gated form's capability
calls still refuse a submit without a token, so the feature cannot be bypassed while its unlock route is unreachable,
it can only be unusable.

### 6.2 Wiring request — none in `bootstrap.ts`

The forms domain's own composition (`packages/server/src/routes/forms.ts`) already threads everything this lane added:
the submissions service gains no new dependency (the password hasher is `node:crypto`, the counter and clock it uses are
the ones it already had), the routes take the same two services, and the migration is additive. `bootstrap.ts` needs no
change, which is why there is no GATE REQUEST for a mount.

### 6.3 Ownership note (paths outside the literal lane list)

- `packages/catalog/src/admin-actions.ts` — `saveFormPasswordAdmin` declared, `bulkFormSubmissionsAdmin` widened to the
  five actions **with the contract's refinement** (the catalogue's own claim is now true), and its bounds imported from
  `@noname/contracts` instead of literals. The catalogue ratchet test
  (`packages/client/src/core/actions/admin-action-schemas.test.ts`, owned by this lane's surface) fails without the
  declaration, and the catalogue is the vocabulary a spec author reads.
- `packages/documents/src/index.ts` — the barrel exports `isFormPasswordSecret`, `FormPasswordSecret` and
  `PASSWORD_SECRET_BOUNDS`. The verifier must run the same shape guard the storage gate runs (the `keylen: 0` hole,
  §1.7-adjacent P1), and the server may only import `@noname/documents`. One line each; same class of note L17 made for
  `MAX_RETENTION_DAYS`.
- `packages/server/tools/route-contracts.ts` + `route-contracts.snapshot.json` — the stripper order fixed (§1.8),
  `packages/server/src/domains/forms/http` added to `CONTRACTED_DOMAINS`, and the snapshot regenerated with
  `node scripts/route-contracts.mts --write`. **The snapshot is a whole-tree artefact: regenerating it also advances
  entries for other lanes' files (≈20 of them) that had drifted since the last write. Only the `forms/http` entry is this
  lane's change**; the rest is the census catching up, and it is listed here so the diff is not misread as this lane
  touching those routes.
- `README.md` and `skills/noname-dev/{SKILL,reference}.md` — the documented dev-schema command is now `db:migrate`
  (D21). Without it, a fresh database created by `db:push` has no `search_text` and `?q=` 500s.
- No `bootstrap.ts`, no contracts barrel, no `deploy/**`, no `workers/**` (only the §6.1 request), no AI, no preview, no
  release, no workflows.

---

## 7. The live walk (for the coordinator, after merge)

Run against the merged build, on the tenant origin. Steps 1–4 need a published form (the demo one) and an admin session.

1. **Set the gate.** Admin → Forms → the demo form → *Edit* → **Password gate**: type `open sesame` → **Save
   password** → "Password saved — publish the form so visitors see the gate" → **Publish**. The editor still shows the
   control as protected after a reload (the projection survives), and **no** screen shows the password or a hash of it
   (check the network panel: `GET /api/forms/<id>` carries `settings.passwordProtected: true` and no `password`).
2. **The gate page.** Open `/f/<slug>` in a private window: a password field appears where the form was (not the
   form, not the "no longer accepting responses" sentence), with no field, title or description in the page source.
   Submit a wrong password → "that password is not correct" appears and the box stays empty; the response is 403 with
   `FORM_PASSWORD_INVALID`. Repeat it eleven times fast → the eleventh is 429 `FORM_PASSWORD_THROTTLED`.
3. **Unlock, and the stale tab (the P0's walk).** Enter `open sesame` → the form renders. Reload the page → it renders
   **without** re-asking (the HttpOnly cookie was re-declared by the resume call, with the *same* deadline: the
   `Set-Cookie` `Max-Age` counts down on each reload rather than restarting at 1800). Clear the cookie and reload → the
   gate is back. Submit a response → the row appears in the admin with the answers.
   **The bypass assertion:** before publishing the gate, open the form in a second window and keep that tab (it holds
   revision `r1`). Publish the gate (`r2`), then in the *kept* tab submit the answers → **403 `FORM_PASSWORD_REQUIRED`
   and no row**, even though `r1` was ungated; unlock in that tab and submit again → accepted against `r1`'s field
   contract. A partial save from the same stale tab is refused the same way.
4. **Freeze, and rotation.** In the admin, change the password to something else and **do not publish**: `/f/<slug>`
   still opens with the *old* password and refuses the new one. Publish → the new one works, the old one is refused —
   **in the same browser session that was already unlocked**, because the token is bound to the stored digest (the
   fingerprint claim): the previously unlocked tab is asked for the new password.
5. **Tag.** Admin → the form → *Submissions* → select two rows → type `vip, follow-up` in **Tag selection** → **Tag**:
   the bar reads "2 tagged", both rows show the chips, and the audit chain has one row per submission with
   `tags: ["follow-up","vip"]`. Type `VIP` → **Tag** again: still one `vip` chip (canonical). **Untag** `follow-up` →
   the chip goes, `vip` stays. Click the `vip` chip on a row → the list filters to the labelled rows and the "Tag" box
   fills with `vip`; **Clear** returns to everything. Select two rows, remove one row's label first, then **Untag**
   the same label on both → no skipped rows (idempotent).
6. **Force-delete, and the evidence written first.** Select an **unpaid** row → **Delete permanently** → confirm → gone
   (no force needed). Select a **paid** row → **Delete permanently** → it is skipped with "a settled or awaiting-payment
   submission is money — archive it instead, or force the delete to record the settlement" and stays. Tick **include
   paid responses** → **Delete permanently** → the confirm says the amount and currency will be recorded → accept → the
   row is gone, and the audit chain shows `forms.submission.delete` with `amountMinor`/`currency`/`force: true` **whose
   timestamp precedes the row's disappearance** — that ordering is the guarantee, not the existence of the row. Delete
   one paid row through `DELETE …?force=true` instead of the bar → the same audit row, naming you as the actor. The
   row's per-row **Archive** button still only archives.
7. **Settings PATCH.** *Submissions* → the retention panel → set 30 → **Save retention** → the copy says "publish the
   form to apply it"; publish → the panel shows `30 days`. In a second tab, change the **closed message** and save it;
   back in the first tab, save the retention window again → **no** revert of the closed message (the panel writes one
   key, not the map). With the message changed in another tab and the panel's copy stale, a save derived from the stale
   read answers 409 `FORM_PATCH_STALE` and the panel says to reload.
8. **Search index.** *Submissions* → search a respondent's name → only that row; search `email` (a field key) → **no**
   rows. Confirm the plan uses the index on the deployed stack:
   `EXPLAIN (ANALYZE) SELECT … WHERE org_id = … AND form_id = … AND search_text ILIKE '%ada%'` shows a
   `Bitmap Index Scan on form_submissions_search_text_trgm` rather than a seq scan (small tables may still choose a
   scan; that is the planner, not the predicate — the assertion is that the predicate *can* use it).

   **This is the one claim in §1.5 the lane could not measure**: no Postgres was reachable, so "the index is the index
   the predicate uses" is argued from the plan shape (an expression the predicate names) and pinned structurally by
   `search-index.test.ts` — the executed plan is owed to this walk step, not proven by a test.

Steps 1–4 are the RFC §5.3 acceptance; 5–8 are §6's. If step 6.1 (the edge manifest) has not landed, run 1–4 on the
dev origin (`http://<tenant>.localhost:<port>/f/<slug>`), where the client dev server proxies `/api`; the capability
calls are unaffected either way.

---

## 8. Known limits (what this does not prove)

- **The live walk has not been run by this lane.** It is the coordinator's, after merge; §7 is the script. No browser,
  no server and no full suite were run in this worktree (the lane contract's rule).
- **The edge does not admit the unlock route yet** (§6.1). The gate is fail-closed while that is true: rendered gated
  forms cannot be unlocked in production, and *no* gated form can be submitted without a token, so the failure mode is
  "cannot open", never "opened without the password".
- **`search_text` is declared in `domains/forms/schema.ts`** with `generatedAlwaysAs`, and `0055`'s snapshot carries
  it, so `db:generate` reports no diff and `db:push` will not drop the column. **`db:push` cannot create it either**: a
  generated column over a SQL function needs the function, and push does not create functions — on a fresh database the
  DDL fails loudly. That is why the documented path is `db:migrate` (README, `skills/noname-dev`, D21); the older
  `db:push` recipe in the README is what this round corrected, and `docs/2026-10-24/DATABASE-MIGRATIONS.md` already
  called migrate "the only correct path" for a fresh environment. The GIN trigram index is a **non-concurrent** build
  inside the migration transaction — correct for a table this size, and the place to move it if the table is ever large
  is `scripts/pg-guardrails.mjs` (whose header documents why CONCURRENTLY cannot live in a drizzle migration).
- **The index's use is argued, not measured.** No Postgres was reachable in this worktree, so the claim in §1.5 is
  structural (the predicate names the indexed expression) and pinned by a test that reads the migration and the
  adapter's SQL; the executed `EXPLAIN` is walk step 8's, not a lane result.
- **A renamed slug orphans its access cookie** (the cookie is named per slug, and the token's claim is per form id).
  Harmless: the stale cookie expires with the absolute window and the token cannot open another form. Recorded rather
  than fixed because tying the cookie to the form id would need the route to resolve the row before it can read the
  cookie. The slug is validated before it is interpolated into the cookie name, so the name cannot carry header syntax.
- **The password has one algorithm** (`scrypt`). The stored shape carries the algorithm so a second one is additive,
  but nothing verifies argon2 today.
- **The bulk tag cap is per row and per call, and the row cap is checked in the service**, not in SQL: two operators
  tagging the same row to eleven labels concurrently could exceed it by one. The array is atomic per write, so no label
  is lost; only the bound can be exceeded in that race.
- **`baseHash` on the settings patch is optional**, and it is a digest of the **read projection** — which excludes the
  password. A concurrent password rotation therefore does not make a settings patch stale: the two writes touch
  different values, and the rotation has its own route. Stated because "the hash guards the definition" is true and
  "the hash guards every setting" is not.
- **`passwordProtected` on the admin row is the draft's flag, not the published one.** The editor's control edits the
  draft; publishing is what a visitor meets, and the control says so. A surface that wants "is the *published* form
  gated" would need a second projection, which nothing yet asks for.
- **The gate is not a substitute for authentication.** It protects a public link, not a person: everyone who knows the
  password sees the same form, and the submission's `ipHash` is the only per-visitor record.
- **`pnpm check:surface` is red in this worktree and was red before this lane** (15 ports files over the 120-line budget
  — `forms/ports.ts` was 430 lines at the base commit; two kernel/platform cycles; five deep auth-http imports). It is
  a pre-existing P2, not caused here, and it is not one of this lane's gates.
- **The client typecheck needs `packages/browser-sdk/dist/index.d.ts`** in this worktree (the package's own build cannot
  write its `dist` here). The gitignored stub L17 documented was re-placed for the same reason; `pnpm -r build`
  regenerates it at merge.

---

## 9. Residual register (after this round)

| Residual | Why it is not here | Owner | Target |
|---|---|---|---|
| The edge manifest entry for the unlock route (§6.1) | `packages/workers/**` is excluded from every lane by the plan | integrator (edge) | with this merge |
| `CapabilityContext.cookies`, so the token stops travelling in the body (D9) | a shared-transport change in `packages/verticals` + `domains/capabilities`, both outside this lane. Accepted by the reviewer as documented | contracts/platform | next capabilities round |
| A second password algorithm (argon2id) | additive by design (`algorithm` is stored); no tenant has asked | forms + security | when a deployment needs it |
| A published-vs-draft `passwordProtected` projection | the editor edits the draft and says so; nothing consumes "is the published form gated" yet | forms ops | if a surface asks |
| Per-member deletion inside a nested setting | RFC 7396 has no syntax for it (D23); a client that needs it would send the whole object | forms + contracts | if an operator asks |
| Tag management (rename a label across rows, a label vocabulary) | a tag has no identity beyond its name; GitHub-style label objects are a product decision | forms ops | if operators ask |
| Keyset tie-break / slug history | pre-existing, named in L17 §7; untouched by this round | forms ops | next forms wave |
| The executed `EXPLAIN` for the search predicate | no Postgres in this worktree; §7 step 8 is where it is owed | integrator (walk) | with the live walk |
