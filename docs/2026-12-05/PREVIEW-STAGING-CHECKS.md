# Preview staging checks — RFC-PREVIEW-002 S4, runnable

**Date:** 2026-12-05 · **Lane:** L6 `preview-toolbar` (D5) · **Script:** [`scripts/preview-staging-checks.mjs`](../../scripts/preview-staging-checks.mjs)
**Companion:** [RFC-PREVIEW-002 §4](../2026-11-26/RFC-PREVIEW-002-PICKER-AND-ATTRIBUTION.md) ·
[PREVIEW-VIEW-CONTEXT-AND-REVIEW-LINKS](PREVIEW-VIEW-CONTEXT-AND-REVIEW-LINKS.md)

---

## Why a script and not a checklist in prose

S4 is five checks that need a seeded tenant and a browser, and the RFC says to record the result in the PR
rather than in a new doc. A prose checklist is re-typed for every release and drifts from what the build
does. Three of the five checks are also **unauthenticated HTTP facts**, so they can be asserted; the two that
need a person are printed with the exact steps and expected result, and stay unticked until someone ticks
them. A script cannot sign in as a tenant admin, and pretending it did is how "the staging script passed"
becomes a lie.

## Running it

```bash
node scripts/preview-staging-checks.mjs --base=https://yogastore.example.com --site=<siteId>
node scripts/preview-staging-checks.mjs --base=http://yogastore.localhost:5173 --site=<siteId> --json
node scripts/preview-staging-checks.mjs --base=... --site=... --out=preview-staging-report.md
```

`--site` is the edge site id (the org id the storefront resolves). Without it, probe 1 is skipped with a
reason: the edge route 404s an unknown site before it authorizes the preview, so there is nothing to assert.

Exit codes: `0` every probe passed (manual boxes remain unchecked), `1` at least one probe failed, `2` usage.

## The probes (no credential needed)

| Probe | Asserts | RFC |
|---|---|---|
| `session-anonymous` | `GET /api/preview/session` without a cookie answers `200 {"active":false}` and does not redirect | no login wall on the preview surface |
| `anonymous-audience-preview` | `GET /api/edge/schema/<site>?previewAudience=…` without a session answers **403**, no redirect | S4.4 |
| `cross-site-exit-refused` | a `POST /api/preview/exit` with `Sec-Fetch-Site: cross-site` is refused by the edge (**403**) | S4.5's CSRF guard |
| `invalid-review-link` | `/api/preview/share/not-a-token` answers **404**, no login redirect | D2, revoked/unknown link |
| `empty-review-link` | `/api/preview/share/.` answers **404**, no login redirect | D2, malformed link |

A `200` on `cross-site-exit-refused` means the base URL is not going through the edge worker (the guard
lives there) — the report says so instead of reporting a false failure.

## The five S4 checks (a person, a browser, a seeded tenant)

1. **A bound audience previews its variant.** Sign in as tenant admin → Admin → Audiences → an audience
   with an **active** binding for `/` → *Preview storefront*. New tab shows that variant; the banner names
   the audience and the variant; the URL carries `previewAudience`.
2. **Preview events are tagged, live events are not.** In the preview tab, click something and inspect the
   analytics batch: `meta.preview` is `true`; the same click on the live site has no such key; `page_view` is
   absent in preview.
3. **A missing binding falls back, visibly.** Pick an audience bound to another page (or remove the `/`
   binding) → preview renders the **default** and the banner says "no binding for this page". No error, no
   blank page.
4. **A signed-out visitor gets 403.** Private window → the same preview URL → 403 and "Preview requires a
   tenant admin sign-in"; nothing renders as the audience. (Probe: `anonymous-audience-preview`.)
5. **Exit preview cleans up.** Click *Exit preview* → banner gone, parameter gone, the next event loses the
   tag. (Probe: `cross-site-exit-refused` covers the guard; the banner itself needs a person.)

## Added in this lane (D1/D2)

| # | Check | Expected |
|---|---|---|
| D1.1 | Editor toolbar: change Locale, then Audience, then Revision | one reload per change, values stick, no `previewAudience`/`locale` in the URL |
| D1.2 | With an audience set, click an internal link in the preview tab | the next page still renders the audience variant (context is in the cookie) |
| D2.1 | *Share for review* → copy → open in a private window | review page opens with the page link and Approve / Request changes; no login |
| D2.2 | Reviewer approves → editor *Refresh status* → republish the changeset → refresh again | pending → approved → approved **stale** (with the warning on the review page) |
| D2.3 | Revoke the share row, or expire it | 404 "no longer available" / 410 "expired"; neither redirects to login |

## S5 — recorded trigger, not run

Server-side default filtering of preview rows in analytics reads stays **gated** (RFC-PREVIEW-002 S5 / D6).
It changes historical numbers' comparability and is invisible until someone reads a report, so it starts
only when one of these fires:

- a report or dashboard is found counting preview rows;
- a tenant uses preview in production;
- preview volume becomes non-trivial in staging analytics.

**Status on 2026-12-05:** no trigger observed. The staging analytics volume has not been measured (that is
what the trigger needs first); this lane did not change any analytics read path, so nothing here can count
preview rows either way. The script prints this section in every report so the trigger is not forgotten.
