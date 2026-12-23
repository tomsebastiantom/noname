# Evaluation — locale-aware routing and scalable locale administration

**Status:** Evaluation only. No product code changed.
**Date:** 2026-12-23 (America/New_York).
**Baseline:** current working tree at `0974e10f` (the working tree already contains unrelated, uncommitted
route-preview work; it was not touched).
**Scope:** the site locales a tenant enables, and how localized content and public URLs resolve. Admin-UI
translation, RTL, localized currency, and notification-template language are separate concerns.
**Interpretation:** "only allowed options" below means the tenant's enabled locales. A URL allowlist
would be a different feature.

## Question

The proposal is:

- admins can add locales to a tenant;
- the tenant's default locale is served at the unprefixed URL (`/test`), so an `en-US` tenant gets
  `/test` in English and an `fr-CA` tenant gets `/test` in French;
- non-default locales get their own URLs;
- every locale selector lists only the tenant's enabled locales, and a one-option selector is not a
  choice the operator has to make.

In other words, "holistic and scalable" means one locale contract used by the edge, the route
resolver, content, admin, preview, and caches. It does not mean adding a dropdown to the existing
route form.

## Bottom line

**Yes, this needs a holistic fix, but the main gap is not the missing admin screen.**

The default-locale half of the example already works: the public page loader sends only the URL, and
the edge resolves that URL in the tenant's configured `defaultLocale` (`packages/client/src/platform/use-app-page-loader.ts:517-527`,
`packages/server/src/domains/edge/service.ts:658-665`). Because routing is org-scoped, two tenants
can already use `/test` with different default locales.

What does not exist is a **public URL space for non-default locales**. The normal public request
never carries a locale, the route resolver never reads a locale prefix from the URL, and route
records have no enforced relationship between their `locale` and their `path`. Adding an admin
"add locale" screen on top of this would create locale rows that normal visitors cannot reach.

The fix should be an explicit **locale registry + canonical URL grammar + one route-resolution
pipeline**. Admin changes, validation, preview, SEO and caching then have one contract to consume.

## What is already in place

- Tenant settings already own `locales` and `defaultLocale` (`packages/contracts/src/documents.ts:307-350`).
- Content values are locale-keyed maps, and writes already reject a locale that is not enabled
  (`packages/server/src/domains/documents/services/content-write.ts:226-239`).
- Content publication is already per-locale (`document_publications`, see
  `docs/2026-12-16/IMPLEMENTATION-LOCALIZED-PUBLISHING.md`).
- Route design is one record per path + locale, with an indexed lookup and a unique constraint
  (`packages/server/src/domains/documents/services/routes.service.ts:341-373`,
  `packages/server/src/domains/documents/schema.ts:205-211`).
- Preview sessions can carry a locale axis for reviewing unpublished translations
  (`packages/server/src/domains/preview/view-context.ts`).
- Content locale fallback is centralized for labels in `packages/documents/src/locale.ts`.

These are useful foundations. The problem is that they are not joined by one URL contract.

## Findings

### 1. Locale is a render override, not part of the public URL

The SPA loader asks the edge for `url=<pathname>` and nothing else
(`use-app-page-loader.ts:517-520`). The edge fills an absent locale from the tenant default
(`edge/service.ts:658-665`). No code parses `/fr-ca/...` into a locale and its relative path.

The schema endpoint does accept `?locale=`, but that is a preview-style override, not a public
route identity; it is also accepted without a preview session. Therefore the same page can be
rendered under several URLs and no canonical URL exists.

Consequences:

- a non-default route is reachable only by an override parameter, not by normal navigation;
- a link copied from preview does not reliably carry the language;
- a crawler or cache sees a path-only URL whose language can change out of band;
- the bot SSR cache is keyed only by site and path (and lowercases the path)
  (`packages/workers/src/routes/storefront.ts:37-59`,
  `packages/workers/src/cache.ts:105-117`): it ignores any locale that is not in the path, and
  lowercasing the whole path will collide case-distinct routes once translated slugs exist.

### 2. Route writes do not enforce locale or URL policy

`createRoute`/`updateRoute` canonicalize a BCP 47 tag and a path, but never check that the locale is
enabled for the tenant (`routes.service.ts:148-160, 341-356`). The admin form limits its own
dropdown, so the server accepts data the UI would not offer. The route API's default query locale
is also hard-coded to `en-US` (`packages/server/src/domains/documents/http/routes/routes.ts:62`).

`path` is a free-form full path. Nothing stops a route at `/fr-ca/about` from being stored with
locale `en-US`, or a locale-prefixed path from being stored for the default locale. There is also
no reserved prefix namespace, so enabling a locale can change the meaning of an existing URL.

### 3. Resolution can return a different locale from the one it reports

`resolveByUrl` tries the requested locale at the path and then the tenant default at the same path
(`routes.service.ts:306-317`). The edge uses the matched route's layout and content, but keeps the
requested/default locale in its response; it discards the matched route's `locale`
(`edge/service.ts:661-665`). A request for French at an English-only path can therefore render
English layout/content while reporting `fr-FR`.

This is both a locale bug and an SEO/cache bug. Fallback must be an explicit result—redirect,
localized fallback, or not found—never a silently mismatched pair.

### 4. The locale registry has no invariants and no admin surface

The tenant-settings PUT merges `locales` and `defaultLocale` verbatim
(`packages/server/src/domains/documents/http/routes/tenant-settings.ts:214-236`); its contract is a
plain string array (`packages/contracts/src/documents.ts:312-313`). There is no server validation
that entries are canonical, unique, or that `defaultLocale` is a member.

In the client, I found no screen or write call that edits those two fields; clients only read them
for route/content/preview pickers. The only way to add a locale today is to craft the tenant-settings
API request. A locale registry can therefore contain `["fr-CA", "fr-ca"]`, an invalid tag, or
`defaultLocale: "en-US"` outside the enabled list.

Removing a locale is equally undefined: existing content is preserved with a `disabled` publication
state, but a route row whose locale is disabled has no lifecycle.

### 5. Locale fallback is duplicated and inconsistent

At least four behaviors exist today:

- `pickLocalizedValue`: exact → tenant default → base language → sorted-first
  (`packages/documents/src/locale.ts:6-23`). This chooses `en-US` over an existing `fr` value for a
  request for `fr-CA`, and it can choose an arbitrary language as a last resort.
- published content composition: requested slice → published default slice only
  (`content-publication.ts:261-271`); no base-language step.
- content/route APIs and edge code still contain hard-coded `"en-US"` fallbacks
  (`edge/service.ts:660, 739, 783`).
- forms pickers use `locales[0]` as the default instead of the setting's `defaultLocale`
  (`packages/client/src/admin/components/forms/FormsAdmin.tsx:1014`,
  `packages/client/src/core/components/forms/logic-editor.tsx:65`), and the forms UI treats
  `locales.slice(1)` as "the translations" (`FormsAdmin.tsx:1260-1268`).

A locale contract is not complete if every consumer invents its own fallback and its own idea of
which locale is first.

### 6. Locale pickers are not one UI behavior

Examples:

- The preview locale menu prepends the default to the locale list, so with a normal settings list the
  default appears twice: `Default (en-US)` and `en-US`
  (`packages/client/src/editor/preview/preview-context.ts:120-132`).
- The route editor preselects the default for a new route, but still renders a one-option select;
  an existing route can also add a saved-but-disabled locale to its option list
  (`PageEntryAdmin.tsx:667-702, 769-772, 955-984`).
- The route list has no locale filter (`packages/contracts/src/documents.ts:895-915`).
- The route content picker lists all entries, not entries that have the selected route locale.

The requested rule—"only the tenant's enabled locales; one option is selected automatically and is
not a question"—is right, but it has to be one shared control and one server-provided list, not a
new condition in every panel.

### 7. Route translations have no shared identity

Each route record is independent. `en-US /about` and `fr-CA /a-propos` have no relationship, so the
system cannot produce a language switcher or `hreflang` alternates for the same page. The current
unique index is `(org, environment, path, locale)` (`schema.ts:205-211`), which is correct for one
locale variant per path, but says nothing about which variants are translations of one another.

This is not required to make `/fr-ca/test` resolve, but it is part of a scalable multilingual URL
model and should not be bolted on after route data is populated.

## Recommended target model

### A. One site locale registry

Keep tenant settings as the stored source of truth, but expose one domain read, e.g.
`resolveSiteLocales(orgId) -> { enabled: Locale[], defaultLocale: Locale }`, used by every server
consumer. Its guarantees:

- every tag is canonical BCP 47, unique, non-empty, and in a stable order;
- `defaultLocale` is one of the enabled locales;
- invalid stored data is reported/fixed by a migration, not silently "repaired" differently at each
  call site;
- the only `en-US`/`en` default is the bootstrap default for a tenant with no saved settings.

Locale lifecycle is explicit:

- **add**: only adds the locale to the registry; it creates no content or routes;
- **disable**: preserves content and routes, makes them non-public, and reports what will stop being
  served; do not silently delete data;
- **change default**: this is not just a label change—it changes which locale owns every unprefixed
  URL. It should be blocked once public routes exist unless it is run as an explicit URL migration
  with a preview of affected URLs. (With the preferred default-unprefixed contract, old and new
  defaults cannot both own the same unprefixed URLs; this tradeoff is unavoidable.)

### B. One canonical URL grammar

Adopt this as a platform rule, not an operator convention:

| Locale | Route path | Public URL |
| --- | --- | --- |
| tenant default (`en-US`) | `/test` | `/test` |
| non-default (`fr-CA`) | `/test` | `/fr-ca/test` |
| non-default (`fr-CA`) | `/a-propos` | `/fr-ca/a-propos` |
| tenant default (`fr-CA`, if that is the default) | `/test` | `/test` |

Rules:

- The URL is the authority for the public locale. Do not infer public locale from a cookie,
  `Accept-Language`, or `?locale=`; language switchers link to the canonical URL.
- The default locale is unprefixed. Its explicitly prefixed form redirects to the unprefixed URL.
- The locale prefix is a reserved first segment using the canonical locale code (choose one casing,
  such as lowercase in URLs with a redirect for other casing). The path after it is the localized
  route path, so translated slugs are supported.
- Only enabled locales are recognized as prefixes. A path beginning with an unenabled or unknown
  segment is an ordinary path, not a locale.
- Enabling a locale checks for existing routes whose first segment would become that prefix and
  refuses/reports the conflict. This is the namespace cost of `/fr-ca/...`.
- Missing non-default variant: redirect (temporary) to the default-locale canonical URL if that
  route exists, otherwise 404. Never serve the default-locale layout at the unlocalized URL while
  claiming the localized locale.

The cost of "default unprefixed" is that changing the default reassigns URLs. That is the right
tradeoff for simplicity, but it must be a protected operation, not an ordinary settings edit.

### C. Route identity and storage

Keep the existing indexed one-variant-per-`(locale, path)` records; do not load a route tree into
memory. Change the meaning of `path` to **the path within that locale**, and let the canonical URL
be derived from locale + path:

- write: route locale must be enabled (existing routes with a disabled locale remain readable with
  a warning, but cannot be published/served);
- write: the operator enters a locale-relative path; the prefix is never typed or stored;
- write: uniqueness is per locale + relative path, matching the existing index;
- read: canonical URL = `urlForRoute(locale, path)` from one helper used by admin, preview, edge,
  redirects and sitemap;
- default-locale variants may share a path with non-default variants without conflict because the
  public prefix differs.

Current route tests mostly already store localized paths such as `/a-propos` for `fr-FR`
(`packages/server/src/domains/documents/services/routes.service.test.ts:294-318`), so the migration
is mostly a clarification of semantics. It still needs a scan for manually prefixed rows and for
locale-like first segments before enabling a new locale.

For language switching and SEO, add a stable **translation group** identity to route variants (an
optional group key inherited by variants of the same page). It does not change URL resolution; it
lets the system know that `/about`, `/fr-ca/a-propos`, and `/de-DE/ueber-uns` are translations.
This can be additive, but deciding it now avoids retrofitting route identity after operators have
created hundreds of ungrouped rows.

### D. One resolver shared by every rendering path

Replace the current "try locale, then default" behavior with a single ordered resolution:

1. normalize the request path;
2. if the first segment is an enabled locale prefix, extract that locale and the relative path;
3. otherwise use the tenant default locale and the whole path;
4. look up the published route variant for `(org, locale, relative path)`;
5. use the matched variant's `locale` as the render locale—never keep an unrelated requested locale;
6. if no variant, apply the explicit missing-variant policy (redirect or 404);
7. resolve the layout and content through the locale/published-content rules.

The same function/port serves the storefront SPA, bot SSR, admin route preview, route resolve API
and tests. Preview may override the locale only through the signed preview session; it should not
create a second URL grammar. The page loader should stop sending an unvalidated locale override for
normal visitors.

### E. One locale fallback policy

Pick one chain and implement it once:

`requested locale → same-language parent (fr-CA → fr, only if content is stored under it) → tenant default → no value`

Do not use "sorted-first" for public content: serving an arbitrary language is worse than falling
back to the site default or showing nothing. Keep admin label fallback deterministic if needed, but
make public content and admin labels use explicit policies rather than one accidental helper.

Route fallback and content fallback are different:

- **route fallback**: missing localized URL → canonical redirect or 404, never the wrong-language
  page under the localized URL;
- **content fallback**: a resolved route/layout may use published default-locale field values for
  missing localizable fields; drafts never participate.

The existing per-locale published slices remain the storage model. This change is about the
selection order and who owns it.

### F. Admin behavior

- Add one Settings → Languages surface to add, enable/disable and choose the default, showing the
  canonical code and display name, the URL prefix it will own, and an impact summary before a
  disable or default change.
- Provide one shared locale picker used by routes, content, forms and preview. Options come from the
  locale registry; if there is one option it renders the selected value, not a select; if there are
  zero it shows an actionable error; a disabled locale with existing data is shown separately with
  a warning, not mixed into new choices.
- Route editor: locale tabs/one picker, a lane-relative path field, and a read-only computed public
  URL preview (`/test` or `/fr-ca/test`). The list shows the computed URL and supports a locale
  filter. "Add translation" copies a route into another enabled locale, inheriting its translation
  group and layout/content references until changed.
- The content picker for a route is scoped to that route's locale (or clearly marks entries with no
  value in that locale).
- Forms and logic editors must use the explicit default-locale setting, never `locales[0]`; their
  translation sections should show only when a second locale actually exists.

### G. SEO and caching

- Canonical URLs come only from the URL grammar and resolved route.
- Alternates/`hreflang` come from the route's translation group and only include published locale
  variants. The current system has no hreflang source.
- Cache keys use the canonical URL; locale must not be a hidden query variant. Bot SSR must derive
  the locale from the path. The current bot cache lowercases the whole path
  (`workers/src/cache.ts:112-117`), which conflates case-distinct routes; normalize only the
  platform prefix, not arbitrary route slugs, or make route paths explicitly case-insensitive.
- Preview/cookie locale remains an admin-only view concern, outside the public cache and canonical
  URL contract.

## Options considered

| Option | What changes | Verdict |
| --- | --- | --- |
| **A. Keep full URLs in route rows and add a prefix parser** | Smallest change; operator still types `/fr-ca/test`; server validates locale/prefix; edge parses it. | Rejected as the target model. It leaves prefix ownership with operators and makes default changes/prefix changes manual URL rewrites. It is acceptable only as a short-lived hotfix. |
| **B. Store a locale-relative path; derive every URL; add translation groups** | Route variant rows remain; URL grammar and prefix ownership live in one place; default changes are a controlled migration. | **Recommended.** It fits the existing indexed per-path/locale model, supports translated slugs, and gives admin/preview/SEO one source. |
| **C. Locale per host/subdomain** | No prefix namespace collisions; each locale is a hostname. | Not now. It adds DNS/TLS/site-discovery work and still needs the same locale registry and resolver. Only justified by a domain-per-market product decision. |

Precedent for the recommended shape: Next.js/next-intl locale routing treats the locale segment as
routing configuration and supports default-unprefixed URLs; Drupal separates an entity's
translations from per-language URL aliases; Shopify Markets uses market/language paths and
hreflang. The common pattern is that **URL locale is derived by the platform**, not copied into
every content field or typed into every path.

## Suggested implementation sequence

This is one coherent slice, not five independent feature patches:

1. **Decision/fixtures first:** write down the URL grammar, missing-variant policy, default-change
   policy and locale lifecycle; add resolver fixtures for the cases in the next section.
2. **Locale registry and admin:** server-side canonicalization/invariants, migration/report for
   existing settings, Settings → Languages UI, shared picker; make all consumers use explicit
   `defaultLocale`.
3. **Route semantics and resolver:** migrate path semantics, enforce route locale/prefix rules,
   implement the one resolver and redirects, update SPA/bot/preview route resolution, fix response
   locale propagation.
4. **Surrounding capabilities:** content picker locale scoping, forms default fix, translation
   groups, hreflang/language switcher, cache-key updates, sitemap.

Every step should leave a buildable, tested state; the public UI should not expose "add locale"
until steps 1–3 are in place.

## Acceptance cases to turn into tests

- En tenant default `en-US`: `/test` renders `en-US`; `/fr-ca/test` renders `fr-CA` if published.
- Fr tenant default `fr-CA`: `/test` renders `fr-CA`; the same org's `/fr-ca/test` is the
  canonical-prefix redirect case.
- Another org with the same paths uses its own default independently (tenancy unchanged).
- Enabling `fr-ca` when a route already starts with `/fr-ca` is refused with that route named.
- A route cannot be created with a locale that is not enabled.
- A request for a missing non-default variant never returns the default layout under the French
  URL/localized metadata; it redirects or 404s as specified.
- Default locale change with published routes is refused or enters an explicit migration path.
- A single-locale tenant sees a fixed value in every locale control and can save without choosing.
- A form/logic label uses the configured default even when the storage order starts with another
  locale.
- Bot SSR, SPA and preview resolve the same locale/route for the same canonical URL; cache entries
  differ by localized path.
- Published content fallback uses the chosen chain and never drafts or arbitrary sorted locales.

## Decisions to confirm before implementation

1. **Missing non-default route:** redirect to the default canonical URL when it exists, or return
   404. (Recommendation: temporary redirect if the default variant exists; 404 otherwise.)
2. **Changing the default locale after public routes exist:** block with a migration wizard, or
   accept a breaking URL change. (Recommendation: block ordinary edits; migration is explicit.)
3. **URL prefix casing:** all-lowercase prefix with redirects to canonical case, or exact BCP 47
   casing. (Recommendation: lowercase URL segment, canonical BCP 47 in storage.)
4. **Translation groups now or later:** add the stable group key now if language switching/hreflang
   is on the near roadmap. (Recommendation: include the key now; build the switcher later.)

## Non-goals / unchanged

- No new database store or microservice is needed. Tenant settings, the documents store, per-locale
  publication rows and the route path/locale index remain.
- Content authored in a disabled locale is preserved, not deleted.
- Admin-interface translation, RTL layout, localized currency and notification-template language
  are separate systems that can later consume the same locale registry.
- No code was changed as part of this evaluation; this document records the recommendation and the
  evidence for it.
