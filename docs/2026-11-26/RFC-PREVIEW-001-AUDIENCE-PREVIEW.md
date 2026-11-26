# RFC — PREVIEW-001: audience preview on the edge schema

**Status:** **Implemented** — 2026-11-26
**Supersedes:** the *segment preview* prescription in
[2026-07-30/ADMIN-PREVIEW-AND-FLAGS-SCOPE](../2026-07-30/ADMIN-PREVIEW-AND-FLAGS-SCOPE.md) §"Option A"
(that document is now banner-marked; keep it as history)
**Relates to:** [PREVIEW-IMPLEMENTATION-PLAN](../2026-11-21/PREVIEW-IMPLEMENTATION-PLAN.md) (the *content* seam — not built)
· [BUILD-STATUS](./BUILD-STATUS.md)

---

## 1. The correction that decides this RFC

The July document specified segment preview as a **client-side** change:

```
/?previewSegment=vip_customer   →   main.tsx substitutes the value for "default"
                                →   "Require admin … in client gate"
```

Three facts about the current code make that the wrong shape, and they are the reason this RFC exists rather than
an implementation note on the old one:

| July premise | Verified today |
|---|---|
| "Client always requests `segment=default`" | The client sends **no** `segment` parameter; `GET /api/edge/schema` accepts template/url/contentRef/locale/edit only ([`edge/api.ts`](../../packages/server/src/domains/edge/api.ts)). |
| Visitor buckets are **segments** | Visitor bucketing is `domains/audiences` — definitions, versions, membership, **experiences**. Flags **reject** `segment` / `segment_group` rules with a migration error ([`flags/flag-validation.ts:34-49`](../../packages/server/src/domains/flags/flag-validation.ts#L34-L49)). |
| A client gate can authorize preview | Variant selection is **server-side**: `audiences.resolveExperience()` → `binding.variantId` → `layout.resolve()` ([`edge/service.ts:150-183`](../../packages/server/src/domains/edge/service.ts#L150-L183)). A browser-side gate is bypassable and would expose unpublished variants to anyone who types the parameter. |

So: **preview is an authorization decision the server makes, and an override only the server can apply.**

## 2. What "preview" means here

> **Preview answers one question: which layout variant would this audience receive on this page?**
> It does not answer "what would this person see?" — that is the content seam below, and impersonation's job
> later.

The audience→variant binding is the platform's personalization primitive. An operator needs to check it before
publishing: did `vip_customer` actually bind to `vip-home`, on `/` and `/products/*`, in this locale?

## 3. The contract

```
GET /api/edge/schema/:siteId?url=/&previewAudience=<audienceKey>
```

| Rule | Behaviour |
|---|---|
| **Authorization** | The caller must hold `tenant:manage` — the same permission the audiences admin panel requires. Resolved from the edge identity assertion or token by `resolveSchemaPermissions`, so no bearer token has to cross the edge. |
| **Anonymous / non-admin** | `403 {"error":"Preview requires tenant admin"}`; the service is never called. |
| **Malformed key** | `400 {"error":"Invalid preview audience"}` — the key must match `^[a-z][a-z0-9_-]{1,63}$`, the same rule definition creation uses ([`audiences/audience-key.ts`](../../packages/server/src/domains/audiences/audience-key.ts)). |
| **Binding found** | The response renders the binding's variant, and `preview = { audienceKey, variantId, pageKey }`. |
| **No active binding for the page** | The default variant renders and `preview.variantId` is `null` — a QA answer, not an error. |
| **Binding exists, variant not published** | The default renders and `variantId` is `null`: preview reports what was actually rendered, never what was requested. |
| **`edit=true`** | Preview is ignored (`preview: null`). The editor is an authoring surface with its own shell; it must not resolve through a visitor binding. |
| **Visitors** | `preview` is `null` on every non-preview response. The field is additive. |

The response shape is [`ExperiencePreview`](../../packages/server/src/domains/edge/ports.ts): `{ audienceKey, variantId: string | null, pageKey }`.

## 4. What it deliberately does not do

- **Unpublished content.** Previewing a variant does not show draft layouts or draft products. That is
  PREVIEW-IMPLEMENTATION-PLAN **P0** (`documents.environment` + `content_snapshots`), still 0% built. Conflating
  the two is how the July document went wrong.
- **Permission impersonation.** The response is projected with the **caller's** permissions, not the previewed
  audience's. An operator previewing `vip_customer` sees the VIP *variant* with their own grants. Permissions are
  identity-derived and are not part of a segment/audience override.
- **Per-user context.** No `contextProperties` override, no impersonation token, no "preview as me". That is
  PREVIEW-IMPLEMENTATION-PLAN P5 (decision trace) or explicit impersonation.
- **A picker UI.** The parameter is the v1 entry point and is documented for operators. A picker belongs in the
  audiences panel (follow-up, §7) and must not add UI-only state.

## 5. Attribution: a preview is a read

The visitor path writes an experience **decision** row and emits `experience.served`, because a real visitor must
be attributable. A preview must not be, or every QA lookup pollutes the audience performance numbers. Therefore,
for a preview request:

- `createExperienceDecision` is **not** called, and no `experience.served` / `experience.rendered` event is emitted;
- the audience **membership** lookup is skipped entirely (`resolveAudienceBinding`, not `resolveExperience`);
- the client suppresses `page_view` while the response carries `preview` ([`browser-observability.ts`](../../packages/client/src/platform/browser-observability.ts)).

**Known gap, recorded rather than hidden:** interaction events fired after render (clicks, add-to-cart) are not yet
tagged `preview: true`. Suppressing them needs a context-level flag in the browser SDK; until then, ignore preview
sessions when reading funnel data, or keep preview to a staging tenant.

## 6. Selection rule: one implementation

Preview must pick the **same** binding the visitor would, or it lies. The filter (page exact, locale exact or
locale-agnostic) and the ordering (locale-exact first, then newest version, then audience key) are now pure
functions in [`audiences/experience-attribution.ts`](../../packages/server/src/domains/audiences/experience-attribution.ts)
used by **both** `resolveExperience` and `resolveAudienceBinding`. Two copies of that rule would drift, and the drift
would be invisible: preview would keep rendering a variant visitors no longer get.

## 7. Acceptance and evidence

| Test | Layer | Where |
|---|---|---|
| An authorized preview renders the binding's variant, creates no decision, emits no served event, and does not consult visitor resolution | service | `edge/service.test.ts` — "renders the named audience's variant without a membership and without attribution" |
| No binding → default renders and `variantId` is `null` | service | "renders the default and reports no binding when the audience has none for the page" |
| The editor lane ignores preview | service | "ignores a preview on the editor lane" |
| Anonymous and non-admin callers get `403` and never reach the service; a malformed key gets `400`; an authorized request passes `preview` through and a visitor request passes `null` | route | `edge/api.test.ts` — four cases under "Edge schema preview authorization" |
| The edge worker forwards `previewAudience` to the origin unchanged and still strips the bearer token | end-to-end hop | `workers/src/routes/proxy.test.ts` — "carries an admin preview audience through to the origin unchanged" |
| Locale-exact binding beats a newer locale-agnostic one; lookup needs no membership | domain | `audiences/service.test.ts` — "audience binding lookup for admin preview" |
| UI | manual | Append `?previewAudience=<key>` to a storefront URL as a tenant admin: the banner names the audience and the rendered variant, and "Exit preview" removes the parameter. `403` renders "Preview requires a tenant admin sign-in". |

## 8. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Preview is a **server-authorized** override on the edge schema, not a client substitution | variant selection and permissions are server-side facts |
| D2 | The selector is an **audience key**, not a raw layout variant | it previews the product primitive (audience→variant), so a wrong *binding* is visible, not hidden |
| D3 | Permission is `tenant:manage` | identical to the audiences panel; no new grant, no new role |
| D4 | A preview **never** writes attribution or emits served analytics | QA reads must not become visitor truth |
| D5 | The editor lane ignores preview | authoring must not resolve through a visitor binding |
| D6 | Preview reports the **rendered** variant, `null` when it fell back | "you asked for X, got default" is the answer an operator needs |
| D7 | No picker in v1; the parameter is the entry point | a picker without a use count freezes the wrong UX |
| D8 | Unpublished content is out of scope | that is the `environment` seam, a different (larger) change |

## 9. Follow-ups, in order

Items 1–2 are specified as a step-by-step build sequence in
[RFC-PREVIEW-002](./RFC-PREVIEW-002-PICKER-AND-ATTRIBUTION.md), including what was verified before proposing them.

1. **Picker in the audiences panel** — a "Preview storefront" action per audience row, opening
   `/?previewAudience=<key>` in a new tab. Needs the panel spec plus one catalog action; no new endpoint.
2. **Interaction-event tagging** — add `preview` to the browser SDK context so every event in a preview session is
   filterable; replaces the "ignore these sessions" rule in §5.
3. **Content preview** — PREVIEW-IMPLEMENTATION-PLAN P0. This RFC does not unblock it and must not be cited as if
   it did.

---

## Appendix — evidence

- No `segments` table or context-engine domain exists; bucketing is `domains/audiences` (definitions, versions,
  membership, experiences).
- `layout.resolve(orgId, template, segment)` still takes a segment, and "default" is the base document
  ([`documents/services/layouts.service.ts:242-259`](../../packages/server/src/domains/documents/services/layouts.service.ts#L242-L259)).
  It returns `null` for an unpublished tenant variant — the reason §3 falls back explicitly.
- Visitor resolution requires a verified user and a URL; anonymous visitors always get `default`
  ([`edge/service.ts:150-166`](../../packages/server/src/domains/edge/service.ts#L150-L166)).
- Flag targeting rejects segment rules: [`flags/flag-validation.ts:34-49`](../../packages/server/src/domains/flags/flag-validation.ts#L34-L49),
  [`flags/evaluation.ts:211`](../../packages/server/src/domains/flags/evaluation.ts#L211).
