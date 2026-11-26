# Review Links — What We Have, What OSS Does, and the Options

**Status:** RFC proposal (not committed) · **Date:** 2026-11-21
**Companion:** [`PREVIEW-IMPLEMENTATION-PLAN.md`](PREVIEW-IMPLEMENTATION-PLAN.md) — phased build with acceptance tests.
**Question:** what is the smallest correct way to let a client review a page change and approve it, before it goes live?
**Method:** repository inspection (2026-11-21) + primary documentation of Payload, Strapi and Sanity, read today.

---

## 1. What we already have (repo-verified)

| Piece | State | Where |
|---|---|---|
| Draft / published / archived | implemented | `documents.status` enum; one published layout per `(type, key, segment)`; publish inserts a published row and archives the sibling |
| Publish action + audit | implemented | `routes/content.ts`, `routes/layout.ts` (`publish(...)` with `auditFromContext`) |
| Per-tenant public read key | implemented | `tenant_settings.publishableKey`, header `x-publishable-key`, fingerprint-cached with a short TTL against rotation |
| Signed, scoped, expiring tokens | implemented pattern | collab tickets (`collab/richtext-collab-ticket.ts`), SSE stream tickets (`notifications/stream-ticket.ts`, `flags/routes/stream.ts`) — HMAC + expiry + resource binding |
| Permission projection per session | implemented | `@noname/auth` capability table, server-side, `no_access` fallback |
| Tenant + segment + locale resolution at the edge | implemented | `domains/edge/service.ts` |
| Editor device previews | implemented | `editor/components/canvas/EditorCanvasPreviewBar.tsx` (full / tablet / mobile) |
| **Client-facing preview** | **absent** | — |
| **Admin preview / impersonation** | **decided, not built** | [`../2026-07-30/ADMIN-PREVIEW-AND-FLAGS-SCOPE.md`](../2026-07-30/ADMIN-PREVIEW-AND-FLAGS-SCOPE.md) |

So: we have the *primitives* (drafts, publish, tokens, projection) and none of the *feature*.

## 2. What the OSS projects actually do (read 2026-11-21)

| Project | Mechanism | Reviewer-facing? |
|---|---|---|
| **Payload** ([docs](https://payloadcms.com/docs/versions/drafts)) | Drafts are versions rows; `_status` field; the `draft=true` read parameter returns the newest version; access control must restrict drafts to logged-in users; preview is *your* frontend + a configured preview URL | **No.** Preview is a developer integration; approval does not exist |
| **Strapi** ([docs](https://docs.strapi.io/cms/features/draft-and-publish)) | Draft and Published tabs; `status` reserved; bulk publish/unpublish; Releases for scheduled publication; API `status` parameter | **No.** Preview is a configured URL in the admin |
| **Sanity** ([docs](https://www.sanity.io/docs/presentation)) | Presentation tool renders the frontend in an iframe; draft mode via a **preview secret** validated against the API, then a `HttpOnly; Secure; SameSite=None; Max-Age=3600` perspective cookie; CORS `allowOrigins` | **No.** It is an editor-side tool, not a shareable client link |

**The pattern across all three:** preview is an *editorial aid* that the implementer wires up. Draft content is gated by session/access control, never by a shareable, revocable, approvable link. (Directus's "shares" feature was not verified — the documented path 404s today; treat as unknown, not as evidence.)

**Conclusion:** the client-facing review link is a **product gap in the OSS market**, not a plumbing gap. That makes it worth building rather than integrating.

## 3. What the client review needs that a plain preview does not

1. **No account.** A client will not accept an invitation to review twice a year.
2. **Revocable.** The link must die when the agency says so.
3. **Version-bound.** Approval of "what I saw" must not silently apply to a later edit.
4. **Read-only.** The reviewer must not be able to change anything.
5. **Scoped.** One tenant, one page, one version — never the fleet.
6. **Auditable.** Who viewed, who approved, when — the thing that already makes the record sellable.

## 4. Options

| | Option | Revoke | Audit | States | Cost | Fatal flaw |
|---|---|---|---|---|---|---|
| **A** | **Stateless HMAC URL** (Sanity-style secret in the URL, no row) | ✗ only by rotating the secret | ✗ | ✗ | hours | Cannot revoke one link; cannot represent "approved" |
| **B** | **DB-backed share token** (`share_id` row: org, doc, version, expiry, revokedAt, createdBy, lastViewedAt, state) | ✓ | ✓ | ✓ | 1–2 days | One lookup per render (cacheable) |
| **C** | **Reviewer account** (invite as a ZITADEL user with a review-only role) | ✓ | ✓ | ✓ | weeks | Onboarding friction; identity sprawl; the client becomes a user of your tenant |
| **D** | **Per-tenant preview deployment** (separate environment per client) | ✓ | ✓ | ✓ | high | Contradicts one-app multi-tenancy; N deployments to operate |
| **E** | **Admin-session preview** (query param + logged-in user) | n/a | ✓ | ✗ | hours | Not shareable — this is what we already effectively have |

**A is what everyone builds first and regrets:** no revocation is a security incident waiting for a client who forwarded the link.

**C is the "correct" enterprise answer and the wrong product answer:** it converts a two-minute review into an account-creation flow, and it puts a foreign identity inside your tenant — exactly the boundary our permission projection exists to defend.

**D is honest isolation with a brutal bill:** per-client deployments mean per-client upgrades, configs and monitoring.

**E is not a feature** — it is what the editor already is.

## 5. Recommendation: B with A's transport

A **DB-backed token whose signed envelope carries only an opaque id**:

```
link  = https://<tenant-host>/review/<token>
token = base64url(payload) + "." + hmac(payload)      // payload: { s: shareId, e: expiresAt }
```

- The **edge verifies the signature** (cheap, no DB) and can 404 quickly.
- The **row is the source of truth**: `share_id`, `org`, `document_id`, `version_ref`, `expires_at`, `revoked_at`, `state`, `created_by`, `last_viewed_at`, `approved_content_hash`.
- Revocation is one UPDATE. Rotation of the signing secret is a break-glass, not the mechanism.

**States:** `pending → approved` or `pending → changes_requested`, plus terminal `expired` / `revoked`. Publish is *not* a state of the share — it is an action by the agency.

**Scope rules (all enforced server-side, in this order):**
1. Signature valid and not expired.
2. Row exists, `revoked_at is null`, tenant matches the host.
3. The document is the one in the row — not any draft of that page.
4. Renderer runs with a **reviewer subject**: read-only capabilities, no admin shell, no other tenant's data, no publish.
5. Any write attempt returns 403 (there is no path to one — the reviewer subject has no write capability at all).

**Client view:** the page as it will look, a fixed bar with *Approve* / *Request changes* / *Comment*, device switcher, a "draft — not live" marker, and a timestamp. Nothing else: no nav, no editor, no settings.

## 6. Where it plugs into publish

**v1: approval does not publish.** Client approval flips the share to `approved` and notifies the agency; publishing stays with the `content:publish` capability, held by an agency user. This keeps the permission model honest — a link holder is not a publisher, and the record says "approved by client X; published by agency user Y", which is the truth.

**v1.1 (opt-in per tenant):** auto-publish on approval, recorded with `actor: client-approval`, still passing the gate. Only offer this after the manual flow has been used enough to trust it.

## 7. The stale-approval problem (the detail that decides whether this is real)

A client approves a version; the agency edits the page and publishes anyway. Now "approved" is a lie.

Fix: store `approved_content_hash` (canonical hash of the rendered document payload) when the approval lands. On publish, if the current draft hash differs:
- the share/approval is marked **stale**, not deleted;
- publish requires an explicit acknowledgement ("approved version changed");

This is the same shape as the three-valued gate verdict we already use for releases, and it is the reason the feature is trustworthy rather than decorative.

## 8. Effort and risks

| Piece | Estimate |
|---|---|
| Token + row + edge verification + reviewer subject | 2–3 days |
| Review page (renderer + bar + states) | 3–5 days |
| Comments (table + thread UI + notifications) | 3–5 days |
| Agency list ("3 clients waiting on you") | 2 days |
| Stale-approval hash + publish guard | 1–2 days |

**Risks:** link leakage (mitigate: expiry default 14 days, single-tenant scope, revoke-on-first-use option, noindex + no sitemap); review on a private/unindexed host (decide: subdomain vs path — subdomain is cleaner for cookies and robots); comments becoming a ticketing system (cap scope: comment, resolve, no assignment).

**Open questions for the owner:** (1) Does the client see the *whole site* or only the changed page? Recommend the page, plus a read-only site browse within the tenant. (2) Do we need approval of a *set* of pages (a "release review") or one at a time? Recommend one now, batch later. (3) Should the link carry a locale? Recommend yes — we already resolve per locale, and approving an English page shouldn't approve the French one.

---

## 9. "A real preview environment we can share" — can it be done with no code changes?

The request is reasonable and it names the better long-term shape. But "no code changes" does not survive contact with the read path. Three distinct things get called a preview environment:

| Kind | What it is | Needs code? |
|---|---|---|
| **Staging copy** | A second deployment with a copy of the data, where you publish and then look | **No** — but see cost below |
| **Draft-mode view** | The same app, serving *unpublished* content to a scoped reviewer | **Yes** — the public read path refuses drafts by design |
| **Content environment / channel** | `preview` and `live` as first-class targets; a tenant pointer picks which one a host serves | **Yes** — schema + resolution + UI |

### Why zero-code cannot show a draft

Verified in the checkout today:

- `documents.status` is `draft | published | archived`; there is **no environment or channel column**.
- Every public read filters `status = 'published'` (`documents/adapters/postgres.ts:189`, and the storefront projection at `:266`).
- Tenant resolution is by **store slug / host** (`storeSlug`, `STORE_PUBLIC_BASE_URL`), not by environment.

So any "real" environment that renders the *current edit* must add one of: a draft read path (scoped reviewer), or an environment dimension (channel), or a copy of the data. There is no fourth option, and no configuration flag that makes the existing read path return drafts — deliberately, because a public key must never leak unpublished content.

Working around it at the database or proxy layer would be worse than useless: it would bypass the permission projection and the status filter that keep tenants isolated. That is a security regression disguised as a feature.

### The zero-code path, priced honestly

A real, isolated, shareable environment with **no code change** is achievable today:

1. A second deployment of the same images (another namespace / compose stack) with its own domain.
2. A **copy of the database** for the tenant(s) being reviewed (`pg_dump` / restore, or a template database).
3. The agency publishes the change *in the copy* (the existing publish flow works there).
4. Share `<slug>.preview.<domain>` with the client.

What it costs: a data copy per review cycle (minutes, and it drifts the moment the copy is made); duplicated secrets; a second environment to patch and monitor; ZITADEL identity care (same issuer, copied org ids); and the client reviews a *copy*, so "what I approved" is one restore away from "what shipped". It is a real environment, but it is staging-by-copy, not review-of-the-change.

### The "best scenario" architecture

If the goal is a genuine preview environment as a product, the right build is **content channels**, reusing machinery we already have for platform releases:

- add an environment/channel dimension to published documents (`live`, `preview`, later `staging`);
- a **tenant pointer** per environment (exactly the `tenant_release_pointers` pattern, applied to content);
- host → environment resolution at the edge (a `preview.` subdomain or a per-tenant preview host);
- publish once to `preview`, promote to `live` when approved (promotion, not re-publishing);
- rollback = move the pointer back.

That gives: a shareable real environment, staging, scheduled release, per-tenant preview URL, and rollback — and it makes the review link a *thin layer over an environment* rather than a special case. It also reuses the gate/verdict machinery, so "promote preview → live" can be refused when verification fails.

It is the largest of the options (schema + resolution + UI + promotion), and it is the only one that scales to "client reviews the whole site, then we promote".

### Decision rule

| If the requirement is… | Build |
|---|---|
| "Show the client this exact change, approve it, ship it" | Draft read path + share token (§5) — small, weeks |
| "Give each client an isolated environment they can browse" | Content channels (§9) — medium, one or two quarters |
| "Just need it this week, no code" | Staging copy — infra only, with the drift cost stated up front |

Do not choose the staging copy as the product. It demos well and then becomes an operations tax: every review needs a copy, every copy diverges, and the thing the client approved is never exactly the thing that shipped.

---

## 10. Proposed implementation (discussion draft — not committed)

The goal: **a real, shareable preview environment per tenant, showing unpublished edits, without copying databases.** Smallest slice that is genuinely useful.

### 10.1 The model change: environments + changesets, not a second publish lifecycle

Add one dimension and one grouping:

```
documents.environment  text not null default 'live'   -- 'live' | 'preview'
documents.snapshot_id  uuid null                       -- the changeset a row was published into
unique (org_id, type, key, segment, environment) where status = 'published'
```

Rules:

- **Drafts stay drafts.** Publishing to preview does **not** consume the draft — it writes a *snapshot* row (`status='published'`, `environment='preview'`). The editor keeps editing the draft; each "publish to preview" replaces that snapshot. This avoids the fork problem Payload and Strapi have to manage ("changed" vs "draft" vs "published").
- **A preview is a changeset, not a page.** Content is documents too — products, collections, assets — with their own draft/published state. Publishing only the layout renders *new structure with old data*, which looks right and is therefore worse than no preview. So "publish to preview" writes **every changed document** (layout + content + assets) into one `content_snapshots` row, atomically.
- **Reference resolution follows the changeset.** `resolveDocumentRefs` currently resolves by document id with no status filter — correct for the editor, wrong for preview, where a page referencing a product must show the *snapshot's* product.
- **Promote = copy the whole changeset → live.** Live rows for every document in the snapshot, in one transaction, then the pointer moves. Rollback is promoting the previous snapshot (kept, not deleted).
- **Resolution gains one argument.** `resolve(org, type, key, segment, environment)`, defaulting to `live`. Every caller that does not pass it — the whole current storefront — behaves exactly as today.
- **The share link binds to the changeset**, not to "the page". Approval records the snapshot id + a canonical hash over the whole set; if anything in it is republished, the approval is **stale**, not deleted.

### 10.2 Where the environment comes from at request time

Host-based, so the same app serves every tenant's preview with no per-tenant setup:

| Host | Environment served |
|---|---|
| `yogastore.example.com` | `live` |
| `yogastore.preview.example.com` | `preview` |
| `preview.yogastore.example.com` | **does not work with a `*.example.com` certificate** — see below |

One resolution step in the edge (it already resolves tenant by slug/host): the leftmost label is stripped to find the
tenant, and the `preview` segment sets `environment`. No new service, no second deployment, no per-tenant configuration.

**The TLS constraint that decides the shape.** A wildcard certificate covers exactly **one** label: `*.example.com`
matches `yogastore.example.com` but **not** `preview.yogastore.example.com` (two labels deep). So:

| Shape | Certificate needed | Verdict |
|---|---|---|
| `<slug>.preview.<base>` | `*.preview.<base>` — **one wildcard, all tenants** | **Recommended** |
| `preview-<slug>.<base>` | existing `*.<base>` | works, but ugly and burns the shared label space |
| `preview.<slug>.<base>` | per-tenant SAN or DNS-01 issuance | rejects — one cert per tenant for a debug surface |
| path `/preview` | none | one deploy, but shares cookies with live and cannot be isolated by host |

**Custom domains** are still an open roadmap item ([roadmap P0](../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md#L278)).
Until they ship, every tenant is `<slug>.<base>` and preview is free. When they do, the preview host becomes
`preview.<custom-domain>`, which needs per-domain issuance anyway — so the rule is: *preview inherits the tenant's
hosting shape, and the certificate is issued for the preview host, never assumed from the live wildcard.*

### 10.3 Endpoints and UI

| Item | Shape |
|---|---|
| Publish to preview | `POST /api/content-snapshots` → changeset over every changed document, returns the preview URL |
| Promote | `POST /api/content-snapshots/:id/promote` → live rows for the whole set + pointer move (audited; later: gate verdict) |
| Read preview content | storefront content API accepts `environment=preview` **only** on the preview host with a credential |
| Read preview | existing read paths + `environment=preview`, reachable **only** through the preview host |
| Editor UI | two buttons: *Publish to preview* / *Promote to live*, plus a copyable preview link |
| Admin | a list of pages whose preview is newer than live ("waiting to promote") |

### 10.4 Security posture

The preview host serves drafts, so it is **token-gated by default**: the preview subdomain requires a signed share cookie (the §5 token) or an agency session; `robots` disallow, `noindex`, and no sitemap entry. Live is untouched — the existing public key path still filters `status='published' AND environment='live'`.

### 10.5 Effort

| Slice | Estimate |
|---|---|
| Schema + migration + adapter (environment in resolution and uniqueness) | 2 days |
| Changeset grouping + content coverage + snapshot-aware refs | 2–3 days |
| Edge host → environment resolution | 1–2 days |
| Preview publish / promote endpoints + audit | 2 days |
| Editor buttons + preview URL + "waiting to promote" list | 3 days |
| Token gate on the preview host | 2 days |
| Tests (resolution isolation, promote, stale approval) | 2–3 days |

≈ **2.5 weeks** for a real, shareable preview environment, with no database copies and no second deployment.

### 10.6 The decisions that are yours (not the engineer's)

1. **Changeset vs lifecycle** — preview as a *changeset* per publish (proposed) or a second draft/published lifecycle per environment (heavier, mirrors Payload). Proposed: changeset.
2. **Host shape** — `<slug>.preview.<base>` (proposed: one wildcard certificate covers every tenant) vs `preview-<slug>.<base>` (free under the existing wildcard, uglier) vs `preview.<slug>.<base>` (needs a certificate per tenant — rejected) vs path `/preview` (no isolation).
3. **Promote semantics** — explicit promote (proposed) vs auto-promote when the client approves. Proposed: explicit; the agency owns the publish action.
4. **Scope of "the site"** — whole tenant resolves to preview (proposed, so internal links work) vs only the shared page.
5. **Is the preview public or always token-gated?** Proposed: token-gated by default, with an opt-out for agencies that want a stable staging URL.

Settle 1–5 and the build is mechanical; leave them open and the implementation will drift into whichever was easiest to code.

---

## 11. Consolidation: one preview seam, four entry points

The [2026-07-30 decision](../2026-07-30/ADMIN-PREVIEW-AND-FLAGS-SCOPE.md) already refused to build two layout-swap systems
(segments answer "which variant", flags answer "what did the merchant toggle", **preview answers "what would X see"**).
The same logic applies here: internal preview, client review, staging and impersonation are **one capability with four
ways of asking**, not four features.

### 11.1 The primitive: a view context

```ts
type ViewContext = {
  environment: "live" | "preview";      // which snapshot set (§10)
  version?: "snapshot" | "draft";       // draft = the in-progress edit, not yet snapshotted
  segment?: string;                     // "what would segment X see"
  locale?: string;                      // per-locale review
  subject?: { kind: "impersonated"; userId: string };  // "what would user Y see"
  flags?: Record<string, boolean>;      // override for the session only
};
```

`resolve(tenant, environment, version, segment, subject, flags)` is the only new seam. Everything downstream —
layout resolution, `$state` bindings, flags, personalisation — already takes a context today; this makes it explicit
and addressable.

### 11.2 Four entry points, one resolver

| Case | How the context is constructed | Extra surface | Audit |
|---|---|---|---|
| **Admin preview** (segment picker) | agency session + toolbar controls | preview toolbar, exit banner | normal request log |
| **Client review** (share link) | signed share token (§5) | Approve / Request changes bar | view + approval recorded |
| **Preview environment** (staging) | host → `environment=preview` (§10) | none; it is just the site | normal |
| **Decision trace** ("why did Y see this") | agency session + user id, **no identity switch** | trace panel: audience match, experience variant, flag values, dropped components | normal |
| ~~Impersonation~~ ("be Y, read-only") | agency session + explicit subject | persistent banner, read-only | **mandatory, separate audit event** — **deferred**, see §11.5 |

The differences are **authorization, chrome and audit** — they are wrappers around one resolver. That is why the earlier
"separate implementation per case" instinct was wrong: the expensive half is shared, and only the cheap half differs.

### 11.3 What must *not* be unified

- **Impersonation must never write.** Acting-as is a read-only view; every write stays the agency user's own action.
  A "become this user" button that can change data is a breach with a UI.
- **Approval is not a preview state.** The share token carries approval; the admin preview does not, and neither does
  the preview host.
- **Expiry and revocation belong to the token**, not to the context: a view context has no lifetime, a share link does.

### 11.4 Order of work (cheapest first, each one builds on the last)

| Step | What ships | Estimate |
|---|---|---|
| 1 | `environment` + snapshot model + `resolve(...)` seam (§10) | ~1 week |
| 2 | Admin preview: segment picker + version toggle over the seam | 2–3 days |
| 3 | Preview host (staging) — the seam wired to host resolution | 1–2 days |
| 4 | Share token + review bar + approval states (§5) | ~1 week |
| 5 | Decision trace — **preferred over impersonation** | 2–3 days |

Steps 2–5 are small **because** step 1 exists. Built in the other order, each becomes its own ontology of "preview"
and we end up maintaining four half-features — which is exactly the failure mode the flags/segments decision warned
about.

### 11.5 Why impersonation is deferred (and what replaces it)

Three different questions get bundled into "impersonation", and only one of them needs an identity switch:

| Question | Needs impersonation? | Answer |
|---|---|---|
| "What does a mobile visitor from Instagram see?" | **No** | segment + device + locale controls |
| "What does a French visitor see?" | **No** | locale + geo claim |
| "Why did *this specific user* see that?" | **No** — a trace answers it | decision trace |
| "Let me literally be that user for a minute" | Yes | impersonation |

Impersonation is a **support/debug tool**, not a product feature: low frequency, the most security-sensitive surface in
the whole preview family, and it can mint a session that looks like someone else's. It also cannot be tested cheaply —
its failure mode is "an admin saw a customer's data without a trace".

**The trace is the better first version**, and it is strictly more informative for debugging:

```
trace(user, page, locale) → {
  audience:    { matched: [...], reason },
  experience:  { variantId, bindingId, version },
  flags:       { key: value, source },
  permissions: { capabilities granted, components dropped, no_access fallback },
  layout:      { template, segment, environment, snapshot }
}
```

It answers "why" rather than "what", needs no identity switch, is safe to show a tenant admin, and is built entirely on
the resolution seam from §11.1 — 2–3 days, not a feature.

**Revisit impersonation only if** support repeatedly cannot resolve a case from the trace — i.e. somebody needs to *see
the rendered page* as another subject, not just the decisions. If so, the constraints are already written in §11.3:
read-only, never mints a token, separate audit event, agency/platform admin only.

---

## 12. Section comments and client-side agent edits

Two capabilities hide in "the client can comment per section and edit with the agent". They have different risk and
different cost, and only one of them is safe as a first move.

### 12.1 Per-section comments — cheap, and only possible because the UI is data

Every layout element already has a stable `elementId`, and the snapshot is an addressable spec. So a comment is:

```
review_comments(id, org_id, share_id, snapshot_id, element_id, locale,
                body, author_kind('client'|'agency'), resolved_at, created_at)
```

- The reviewer clicks a section, the comment anchors to `element_id` — not to coordinates. A screenshot tool cannot do
  this; a pixel-based review cannot survive a responsive breakpoint.
- Comments are **read-only** with respect to content: they never touch the draft or the live row.
- The agency sees them in the editor, beside the element, and in a "changes requested" list; resolving a comment is an
  agency action.
- **Orphaning is a real state, not an error:** if the structure changes and the element disappears, the comment moves to
  an "orphaned" list keyed by its last known element path, rather than vanishing.

Cost: ~1 week (table, anchors, review-bar thread, editor-side surfacing).

### 12.2 Client editing via the agent — safe only as a *proposal*

The dangerous version is "the client can edit". That grants a foreign identity write access inside the tenant, which
is exactly the boundary §5 was designed to protect — and it puts an unaudited edit one click from live.

The version that works is **suggest mode**, which we already have the machinery for:

1. The client asks the agent for a change in plain language ("make this headline shorter", "use our Q3 photo").
2. The agent runs against the **snapshot**, not the live draft, and produces a **proposed patch** — a spec diff
   validated against the component catalogue, exactly like the editor's own validation.
3. The proposal is stored and attached to the section: `review_proposals(id, share_id, element_id, patch, rationale,
   state('open'|'accepted'|'rejected'), author_kind, created_at)`.
4. The **agency** accepts (patch applied to the draft, normal author) or rejects with a reason. The client never writes.
5. The audit trail says: proposed by client agent, accepted by agency user — which is the truth, and is far more
   valuable than "the client logged in and changed something".

What this preserves: `content:suggest` is a new capability the reviewer subject holds; `content:write` and `publish`
remain agency-only. The review token cannot be escalated into a write session.

**Security notes that are not optional:**
- **Prompt-injection surface.** Client text becomes agent instructions; the agent's output is a patch, validated
  against the catalogue and applied only by an agency user. The worst case is a nonsense proposal, never a script.
- **Cost and abuse.** Per-tenant proposal budget, per-share rate limit, and the agent call is metered like any other.
- **No arbitrary code, no data access beyond the snapshot.** The agent sees the snapshot and the tenant's content
  types; nothing else.

Cost: ~1.5–2 weeks on top of §12.1 (proposal store, agent prompt scoped to a snapshot, diff view, accept/reject).

### 12.3 Why this is the strongest version of the feature

It puts the agent **inside the review loop**, where the work actually happens, and it produces something a
screenshot-based review or a plain builder cannot:

- per-section conversations anchored to real elements;
- client requests turned into validated, reviewable patches;
- an approval that means "this exact snapshot, including these accepted proposals".

### 12.4 Increments

| Step | Ships | Estimate |
|---|---|---|
| 4b | Section comments + review bar threads + orphan handling | ~1 week |
| 4c | Proposals: `content:suggest`, agent scoped to a snapshot, accept/reject | ~1.5–2 weeks |
| 4d | Approval covers the snapshot *plus* accepted proposals (hash includes them) | 2–3 days |

Do 4b before 4c. Comments prove the review loop is used at all; if clients never comment, the agent proposal feature has
no buyer, and we will have built an expensive demo.
