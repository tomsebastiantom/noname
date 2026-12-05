# Preview & Review — Implementation Plan

**Status:** proposed — **P0, P1 and P2 built in session-cookie form (2026-11-26).** Documents carry `environment`
(`live` | `preview`, default `live`), a preview publish writes one `content_snapshots` group (`0027`), promote upserts
the set to live in a transaction, reference resolution is environment-aware, and the public content list is live-only.
On top of that: **`POST /api/preview/sessions`** mints a one-hour signed session, **`/preview/enter?token=`** sets it as
an HttpOnly cookie, **`/api/edge/schema`** resolves layout *and* content from the preview environment when that cookie
is valid, and the storefront renders a **preview bar with an exit action**. The **`preview.<tenant-slug>` host** maps to
the same store (the label is reserved, and the shared slug parser skips it). **Not in this form:** the toolbar's
locale/segment controls, share links (P3), comments (P4), the decision trace (P5). **Verified two ways:** unit tests, and a
**real HTTP flow against a live server** — `GET /api/preview/enter?token=…` returned **302 with an HttpOnly `nn_preview`
cookie**, the following `GET /api/edge/schema` returned `previewMode: "preview"` with the **preview** layout, the session
probe reported the snapshot id, and `POST /preview/exit` returned the page to the **live** layout. What that flow does
not cover is the browser rendering the bar itself — that stays a manual check.
The *variant* half of admin preview shipped separately as
[`RFC-PREVIEW-001`](../2026-11-26/RFC-PREVIEW-001-AUDIENCE-PREVIEW.md).
**Date:** 2026-11-21 · **Design:** [`REVIEW-LINK-OPTIONS.md`](REVIEW-LINK-OPTIONS.md)
**Goal in one sentence:** a client opens a link, sees the real site with an unpublished change, comments on a section
and approves — and the same seam serves admin preview, a staging host, and a "why did this user see this" trace.

**Definition of done:** `preview.<tenant-host>` serves the site with unpublished snapshots; a signed share link opens
one page of it; a comment lands on a specific section; an approval binds to that snapshot; a later edit makes the
approval stale; and the live site, its public reads, and its permission model are unchanged.

---

## 1. Non-goals (explicitly out)

- Impersonation ("be this user"). Deferred — replaced by a decision trace (§11.5 of the design doc).
- Client **write** access. The reviewer holds `content:suggest`, never `content:write` or `publish`.
- Agent proposals (§12.2). Phase 6, only after comments prove the loop is used.
- Per-tenant database copies or a second deployment.
- Platform releases. Those are a different object (`release`, `release_channels`); content environments must not be
  confused with them, and no release code is touched.

## 2. The seam (one change everything else hangs on)

```ts
resolve(org, { type, key, segment, locale, environment, version? })
// environment: "live" | "preview"   default "live"
// version: "snapshot" | "draft"      only meaningful in preview
```

Plus one column and its uniqueness:

```
documents.environment text not null default 'live'
unique (org_id, type, key, segment, environment) where status = 'published'
```

Default behaviour for every existing caller is unchanged — that is the safety property this plan depends on.

### 2.2 What exists today (P0 progress, 2026-11-26)

| Piece | State |
|---|---|
| `documents.environment` | **built** — `live` \| `preview`, default `live`; both unique keys include it (`0026`) |
| `resolve(org, …, environment)` | **built** — default `live`, so no existing caller changes behaviour (the plan's safety property) |
| Storefront content list | **built** — filters `environment = 'live'`; a preview snapshot cannot leak to a public read |
| `content_snapshots` + `documents.snapshot_id` | **built** (`0027`) — a snapshot groups the set; preview rows carry `snapshot_id` |
| Publish-to-preview | **built** — `POST /api/documents/snapshots/:id/publish` copies the selected drafts into `preview` under the snapshot; **the drafts are not touched** |
| Promote | **built** — `POST /api/documents/snapshots/:id/promote` writes the set to live in one transaction and marks the snapshot `promoted`; a second promote is refused |
| `resolveDocumentRefs` environment-aware | **built** — preview resolves a reference from the snapshot's copy (matched by `type`/`key`/`segment`, because a preview publish creates a new row id); a reference the snapshot did not include falls back to live; a live read never resolves a preview row |
| Signed preview session + host | **built** — `POST /api/preview/sessions` (editor permission) mints a 1-hour HMAC session; `/preview/enter?token=` sets an HttpOnly cookie; `/preview/exit` clears it; `/api/edge/schema` resolves preview layout *and* content when the cookie is valid and `preview.<slug>` maps to the same store (`preview` is a reserved slug; the parser skips the label) |
| Admin toolbar | **built, minimal** — a storefront bar showing "Previewing unpublished changes" with an exit action, plus the server-truth `previewMode` flag that also tags preview analytics. **Not included:** locale/segment selectors (they remain URL-driven), revision switcher |
| Share link (P3) / comments (P4) / trace (P5) | not built |

**Correction recorded while building it (2026-11-26):** §2 describes promote as writing "the live rows for the
whole snapshot", which reads like a new versioned row per document. The table's actual invariant is **one row per
`(org, type, key, segment, environment)`**, so promote *overwrites* the live row (or creates it if the tenant has none);
inserting a second live row collides on `documents_tenant_type_key`. Publish-to-preview has the same shape in the
preview namespace. Both operations are therefore upserts inside a transaction, and the drafts never collide.

**Session decision (2026-11-26, revised 2026-11-27).** The preview credential is a cookie, and **minting sets it in the
same request**: `POST /api/preview/sessions` is authorized by the editor's bearer token and answers with
`Set-Cookie: nn_preview=…; HttpOnly; SameSite=Lax; Path=/` (no `Domain`, so it never leaks to a sibling host). The
toolbar then reloads. The earlier shape returned an `enterUrl` for a plain navigation — and a navigation can only carry
a cookie, while the admin's JWT lives in `sessionStorage` (mirrored to a `Domain=.localhost` cookie that Chrome drops for
subdomains), so that navigation arrived with **no credential** and got 401. Authorizing and delivering in one request is
the root-cause fix, not a workaround: it is also how Sanity, Contentful and Strapi set a preview perspective.

`POST /api/preview/exit` is deliberately **public**: it deletes only the caller's own cookie, reads nothing and grants
nothing, so a CSRF that clears preview mode accomplishes nothing observable. That argument is a reason, not a control, so
the edge also refuses a cross-site POST to it (`Sec-Fetch-Site` guard in
`workers/src/routes/preview-exit-guard.ts`; verified 403 cross-site / 200 same-origin against the running worker). The
guard lives at the edge because that is the only layer that knows the public origin — behind the proxy the API sees
`127.0.0.1:port`, so an API-side Origin check would compare the wrong hosts. **Minting stays authenticated**, and a
shareable, revocable token link stays P3's design rather than an early bypass.

There is **no server-side revocation list** — a one-hour TTL is the revocation window, stated rather than implied. The
deeper consequence is unchanged and deliberate: enter preview **on the host you intend to browse**, because the cookie is
host-only by construction (that is the isolation [`REVIEW-LINK-OPTIONS`](REVIEW-LINK-OPTIONS.md) §5 asked for).

**Entry is authenticated, and that is deliberate.** An earlier cut made `/api/preview/enter|exit|session` public (the
token alone as credential). That is the right shape for a *shareable review link* — the P3 design, which needs
revocation, approval and audit — but it widens the unauthenticated edge surface for no reason while the only consumer is
a signed-in editor. So: **admin preview now goes through the normal edge JWT**; the token-verified public entry lands
with P3 and its own design, not as a bypass added early. Two supporting fixes came out of running the stack: the
sessions live under `/api` because the dev client proxies only `/api/*` (otherwise the enter link hit the SPA fallback
and exit could not clear the cookie), and the edge proxy now sets `redirect: "manual"` so the API's 302 + `Set-Cookie`
reaches the browser instead of being followed on the API origin. A third one surfaced only in the browser: the edge
proxy **built its upstream headers from scratch and never forwarded cookies**, so the API never saw `nn_preview`,
`previewMode` stayed null and the storefront rendered live content with no bar. The fix is a one-cookie allowlist
(`workers/src/routes/cookie-forward.ts`): only `nn_preview` crosses to the origin. Blanket forwarding is what nginx does
by default, but this proxy already constructs its headers and authenticates with its own HMAC/assertion, so least
privilege is cheap — and the origin verifies the token inside the cookie itself, so the edge is trusted with nothing
new. **Browser evidence (2026-11-26):** with the cookie set, the storefront renders "Previewing unpublished changes —
this page is resolved from the preview environment. · Exit preview"; clearing the cookie and reloading removes the bar
and returns the page to live. The **Exit button's click** still needs a signed-in editor, and editor login is currently
blocked in this environment by a down Zitadel (`/api/auth/*/login` → 502); the endpoint itself is HTTP-verified
(302 + cookie cleared).

**Cookie interactions (checked against the earlier RFCs, 2026-11-26).** No conflict with the checkout/session design:

- **The session/checkout cookie is untouched.** The client keeps it in `auth/session.ts` with `Domain=.localhost`; the
  edge still strips it before the origin (it forwards only `nn_preview`), and the server reads no cookies except the
  preview one. Buyer/session behaviour is exactly as before.
- **The preview cookie is host-only by construction** (no `Domain` attribute, `Path=/`, `HttpOnly`, `SameSite=Lax`), which
  is the isolation [`REVIEW-LINK-OPTIONS`](REVIEW-LINK-OPTIONS.md) §5 asked for: a cookie set on the live host is not
  sent to `preview.<slug>`, and vice versa. The consequence is deliberate and documented — enter the preview **on the host
  you intend to browse**.
- **Hardening — built 2026-11-27, not deferred:** [`RFC-PACK-001`](../2026-11-26/RFC-PACK-001-TRUST-MODEL.md) R3 wants
  session cookies `HttpOnly`, `Secure`, `SameSite=Lax`, `__Host-`-prefixed and host-only. The preview cookie now meets all
  five **by default in production** (`__Host-nn_preview` + `Secure`), with the plain name in development where `__Host-`
  is impossible on HTTP. Details and acceptance checks: "Production cookie hardening — runbook" below.
- **One stale claim elsewhere:** [`eval/14`](../2026-11-25/eval/14-sensitive-surface-exclusion.md) states the server sets
  "no cookies at all"; that is no longer true (this feature sets one). The eval is a point-in-time finding, but a reader
  should not trust that line without the note here.

**Design gap found by the browser test — fixed 2026-11-27.** Sign-in succeeded, but the authenticated enter navigation
answered 401 (JWT in `sessionStorage`, no cookie on the navigation). Root cause: authorization and cookie delivery were
split across two mechanisms. Fixed by activating on mint (`POST /api/preview/sessions` sets `nn_preview` itself) and by
making exit public; the enter route is deleted. **Browser-verified (2026-11-27, Playwright + cached Chromium):** with the
preview cookie present the storefront renders the bar; clicking **Exit preview** issues `POST /api/preview/exit` → **200**,
the cookie count goes **1 → 0** and the bar disappears. The mint step itself is covered by unit tests (the browser run
used a directly-set cookie because the dev API port was contested by another session); the edge `Sec-Fetch-Site` guard was
verified separately against the running worker (cross-site → 403, same-origin → 200).

This is the caveat that re-scoped P0. Sections are bound to content (products, collections, assets), and **content
documents have their own draft/published state in the same table**. A preview that only carried the layout would render
*new structure with old data* — worse than no preview, because it looks right.

Two consequences:

1. **`environment` applies to every document type**, not layouts only. That is free (one table), but every read path
   must participate: edge layout resolution, the storefront content API, and reference resolution.
2. **Preview must be published as a set.** Publishing one layout and three products separately creates intermediate
   states where a page references content that is not in the snapshot, or content exists but the page does not.

So the unit is a snapshot group:

```
content_snapshots(id, org_id, label, created_by, created_at, state)
documents.snapshot_id  uuid null      -- set on rows published into that snapshot
```

- "Publish to preview" writes **all changed documents** (layout + content + assets) into one snapshot, atomically.
- **Promote** writes the live rows for the whole snapshot in one transaction, then moves the pointer.
- The approval hash covers the whole snapshot, not one document.
- `resolveDocumentRefs` must resolve the **snapshot's** version of a referenced document in preview — today it looks up
  by id with no status filter, which is correct for the editor and wrong for a preview.

## 2a. Production cookie hardening — runbook

**Why.** `Secure` keeps the token off plain-HTTP requests; `__Host-` makes the browser reject the cookie unless it is
`Secure`, `Path=/` and has **no `Domain`** — turning "we remembered not to set Domain" into an enforced guarantee, which
is exactly the host isolation this design relies on. Neither is safe to leave as a human checklist, so both are
**derived from the environment**:

| Environment | Name | `Secure` | Notes |
|---|---|---|---|
| development (`NODE_ENV != production`) | `nn_preview` | off | `__Host-` cannot exist on HTTP |
| production (`NODE_ENV=production`) | `__Host-nn_preview` | **on** | default; cannot be forgotten |
| override | `PREVIEW_COOKIE_NAME` | `PREVIEW_COOKIE_SECURE` | a name starting `__Host-` forces `Secure` regardless |

**What is already done in code**
- `previewCookieName()` / `previewCookieSecure()` in `domains/preview/token.ts`; the mint route uses both
  (`HttpOnly`, `SameSite=Lax`, `Path=/`, **no `Domain`**).
- The reader uses the configured name; **exit clears both names**, so a browser that still holds a pre-deploy cookie ends
  up clean.
- The edge forwards **both** cookie names (`workers/src/routes/cookie-forward.ts`), so production needs no allowlist
  coordination; everything else is still stripped.

**Acceptance checks (run in staging over HTTPS)**
1. `curl -i` the mint (signed-in editor): `Set-Cookie` starts `__Host-nn_preview=`, contains `Secure`, `HttpOnly`,
   `SameSite=Lax`, `Path=/`, and **no `Domain`**.
2. In the browser console on the live host, `document.cookie` does **not** contain `nn_preview` (HttpOnly).
3. A cookie set on `preview.<host>` is absent on the live host and vice versa (host-only).
4. Exit clears it and the preview bar disappears.

**If someone deploys with plain HTTP:** the cookie still works but is not `Secure`; that deployment is misconfigured, not
silently safe — the production default exists precisely so this is opt-out, never opt-in.
## 3. Phases

### P0 — the seam + changeset (≈1.5 weeks)

| Deliverable | Acceptance |
|---|---|
| `environment` column + migration (existing rows default `live`) | `db:migrate` on a fresh DB reproduces the schema; live rows untouched |
| Publish-to-preview writes a **snapshot** row, leaving the draft intact | publishing preview twice replaces the snapshot; the draft is still editable |
| `resolve(...)` gains `environment`, defaulting `live` | every existing test passes without modification |
| Public read path filters `status='published' AND environment='live'` | a preview snapshot is **invisible** to `x-publishable-key` reads (new test) |
| Promote copies snapshot → live in one transaction, audited | promote twice is idempotent; audit row names the actor |
| `content_snapshots` + `documents.snapshot_id` | a snapshot groups every changed document, not one page |
| Publish-to-preview writes a **changeset** (layout + content + assets) | a page in preview shows new structure **and** new data; partial publish is impossible |
| `resolveDocumentRefs` is environment-aware | a preview page referencing a product shows the snapshot's product, not the live one |
| Storefront content API accepts `environment=preview` **only** on the preview host with a credential | live host cannot request preview content, even with the publishable key |

**This phase alone changes nothing user-visible** — and it is the only phase that touches the storefront read path, so it
gets the strictest tests.

### P1 — admin preview (≈2–3 days, after P0)

- Toolbar over the seam: segment picker, locale, `version: draft | snapshot`, device.
- A banner that says "preview — not live" and a one-click exit.
- No new permission: an agency user previewing their own tenant is just a normal read with a context.

**Acceptance:** an admin can see a draft page as segment X without publishing; nothing is written.

### P2 — preview host (≈2–3 days, after P0)

- Edge resolves `<slug>.preview.<base>` → `environment=preview` (wildcard TLS `*.preview.<base>` covers every tenant; a `preview.<slug>` prefix would need a certificate per tenant — see §10.2 of the design doc).
- Route guard: the preview host requires an agency session or a signed share cookie; `noindex`, no sitemap, no robots.
- The preview URL appears in the editor after "Publish to preview".

**Acceptance:** live host unaffected; preview host 401s without a credential; preview pages never appear in the public
storefront API.

### P3 — share link + approval (≈1 week, after P2)

- `review_shares(id, org, share_id, document_id, snapshot_id, locale, expires_at, revoked_at, state, created_by,
  approved_content_hash, last_viewed_at)`.
- Signed envelope carries only `{s: shareId, e: expiresAt}`; the row is the source of truth.
- Reviewer subject: read-only capability set; **no** path to write or publish.
- Review bar: *Approve* / *Request changes* / *Comment*; states `pending → approved | changes_requested`, plus
  `expired` / `revoked`.
- **Stale approval:** approval stores the snapshot's canonical hash; if the preview snapshot is republished, the
  approval is marked stale and promote requires an acknowledgement.

**Acceptance:** revoked link 404s immediately; expired link 410s; approving a snapshot then republishing it marks the
approval stale; promote of a stale approval is refused without an explicit ack.

### P4 — per-section comments (≈1 week, after P3)

- `review_comments(id, org, share_id, snapshot_id, element_id, locale, body, author_kind, resolved_at, created_at)`.
- Anchor to `elementId`; the review bar lists threads; the editor shows them beside the element.
- **Orphan handling:** if the element disappears in a newer snapshot, the thread moves to an "orphaned" list with its
  last known path — never silently dropped.
- Comments are read-only with respect to content; resolving is an agency action.

**Acceptance:** comment survives a snapshot republish when the element still exists; orphans when it does not; a client
cannot resolve or delete.

### P5 — decision trace (≈2–3 days, replaces impersonation)

- `trace(user, page, locale)` returning audience match, experience variant, flag values + sources, granted
  capabilities, dropped components, layout template/segment/environment/snapshot.
- Surfaced in admin only. No identity switch, no token minting.

**Acceptance:** for a seeded user it explains the resolution without rendering as them; it never exposes another
tenant's data.

> **Re-scoped 2026-12-05 (recorded, not silently substituted).** The trace that shipped (D4, `lane/L11`) is a
> **promotion decision trace**: `trace(org, changeset)` explaining *why a version is (or is not) promotable* —
> governing reviewer verdict, the revision it was approved at versus the current one, `stale`, the refusal
> blockers, and the readable history — read from the changeset, its shares and its comments. It does **not**
> answer the resolution question above: audience match, experience variant, flag values and their sources,
> granted capabilities and dropped components are not part of it. That work remains open as the original P5;
> it needs the edge/audiences/flags/capabilities read models, none of which are preview-domain data. The
> decision and its alternatives are in
> [L11-COMMENTS-AND-DECISION-TRACE](../2026-12-05/L11-COMMENTS-AND-DECISION-TRACE.md) §3 D4 and §7.

### P6 — later, only on demand

Agent proposals (`content:suggest` → validated patch → agency accept), batch review (a set of pages → one promote),
scheduled promote, and impersonation if support genuinely cannot work from the trace.

## 4. Sequence and what each phase unlocks

| Week | Phase | Unlocks |
|---|---|---|
| 1 | P0 seam | the model; nothing visible |
| 2 | P2 host + P1 toolbar | **a shareable real preview environment** (token-gated), plus working admin preview |
| 3 | P3 share + approval | client review with approve / request changes |
| 4 | P4 comments | section-level conversation |
| 5 (optional) | P5 trace | "why did this user see this" |

The critical path to the thing that was actually asked for — a shareable real preview environment — is **P0 → P2**,
about a week and a half. Sharing *with approval* is P3; comments are P4.

## 5. Decisions that must be taken before P0 starts

Defaults are proposed; each one changes code if flipped later.

| # | Decision | Default |
|---|---|---|
| 1 | Snapshot per publish (not a second lifecycle) | snapshot |
| 2 | Host shape | `<slug>.preview.<base>` — one wildcard certificate for all tenants (a `preview.` prefix needs per-tenant certs) |
| 3 | Promote | explicit, agency-initiated |
| 4 | Scope of preview | whole tenant resolves to preview (internal links work) |
| 5 | Preview access | token-gated by default, opt-out to open staging per tenant |

## 6. Risks

| Risk | Mitigation |
|---|---|
| Storefront leaks preview content | P0 test is explicit: preview snapshot invisible to the public key; the filter is `status AND environment` |
| Preview URL indexed / forwarded | `noindex`, no sitemap, token-gated, 14-day default expiry, revocable |
| Approval becomes a lie | canonical content hash on the snapshot; stale state blocks promote without ack |
| Comments rot when structure changes | orphan list keyed to last known element path |
| Seam spreads into every caller | `resolve` defaults to `live`; only the edge passes `environment` |
| Scope creep into agent editing | P6 gated on comment usage, not on enthusiasm |
