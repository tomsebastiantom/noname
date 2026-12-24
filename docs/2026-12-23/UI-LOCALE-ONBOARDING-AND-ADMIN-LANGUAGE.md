# UI design and spec-driven-ui review — locale onboarding and admin language

**Status:** Approved by owner (2026-12-23), updated to the approved model. No code, catalog schema,
layout seed or translation JSON is changed here. Another process picks up implementation.
**Date:** 2026-12-23 (America/New_York)
**Skill:** `.dsh/skills/spec-driven-ui` (read with `reference.md` and `props-contract.md`)
**Related RFC:** [RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md](./RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md)
**Terminology:** *tenant* is the customer org; *platform operator* is the operator in the platform org;
*public site* is the tenant-facing storefront.

## 1. Language model

- **Tenant site default and site locales** are tenant-owned. A tenant may enable any supported site
  locale and use any supported site locale as its default; admin-pack availability does not restrict
  it.
- **Admin-UI language** is platform-owned. Both admin surfaces offer all seeded admin packs. A
  platform admin sets a platform-level fallback language; each admin user may save a personal
  preference. Resolution: preference → platform fallback → base source text. The tenant default is
  never used for admin UI.
- **No tenant onboarding UI.** Self-serve signup captures the site default; platform onboarding
  captures it for platform-created tenants. The first admin lands on the dashboard.
- **Site missing-locale behavior** remains the tenant's existing `not_found` (404) or `redirect`
  policy. The admin-UI fallback never applies to site content.

New UI in this change:

1. a **default-language field** on the public self-serve signup;
2. a **platform-operator onboarding** panel/route that creates a tenant with a required default and
   an optional first-admin invitee email;
3. an **Admin language** panel in both admin surfaces;
4. a **platform admin fallback language** setting.

## 2. Surfaces and interactions

### A. Public self-serve signup — default language field

Add a required default-language selector to the existing custom `SignupForm` catalog component.
Options are all supported site locales. The form remains platform-owned and is not a tenant Forms
definition. The selected value goes through the signup contract and provisioning; the tenant starts
with that explicit default. No tenant-admin onboarding follows.

### B. Platform-operator onboarding — create a tenant with a default

**Entry:** a new platform-admin panel/route; the platform console tenant list links to it. The
existing inline creation form becomes a link or requires the same default.

```
Onboard a tenant

Tenant slug             [ yogastore                  ]
Default site language   [ Français (Canada)       ▾ ]
                        All supported site locales are eligible.
                        You can add more later in Languages.
First admin email       [ admin@example.com          ]   optional
                        Invites the first tenant admin; not the operator's email.
[ Create tenant ]
```

After creation: show provisioning progress and invite result; link to the tenant's Languages panel
and tenant list. The invitee's login lands on the admin dashboard; there is no tenant onboarding.

### C. Admin-UI language panel — both admin surfaces

**Entry:** a new seeded Account-section panel (tenant surface) and a platform-console equivalent.
It is a separate panel, not a structural edit to the published account panel.

```
Admin language

This changes only the language of your admin interface.
It does not change the public site.

Your admin language     [ Use platform default    ▾ ]
Available languages come from the seeded admin packs.

[ Save language ]
```

- No site-default row. The tenant default never controls admin UI.
- Options are all seeded admin packs, on both surfaces.
- "Use platform default" clears the preference and falls back to the platform admin fallback
  language, then base source.
- Saving changes only the current user's profile preference; it does not change the public site,
  tenant default, or another user.

### D. Platform admin fallback language setting

A platform-admin setting, not a tenant setting. It selects one seeded admin pack as the fallback for
both admin surfaces. It never applies to site content. If the selected pack is missing a key, the
base source text is used.

### E. Tenant Languages — site content

The existing L85 Languages form remains the tenant control for site locales, the site default and
the `not_found`/`redirect` missing-locale policy. A platform operator can still edit the selected
tenant's Languages/policy through the per-tenant platform form (Q10). These controls are independent
of the admin-UI language and fallback.

### F. First login

Self-serve: post-verification login lands on the admin dashboard; no onboarding route. Platform
created: the optional invitee login lands on the dashboard. The existing Languages settings page is
the later place to add/remove languages and change the default.

## 3. Copy and translation

- All new copy is flat props at the top level; no TSX lookups.
- Admin labels are translated by platform-owned seeded label packs; the base source remains the
  final fallback. Unknown pack keys are rejected at seed time.
- Signup copy remains in the existing signup layout; the new default-language field is a code/
  contract change, not a tenant-configurable form.
- Language names are autonyms from the shared locale registry.

## 4. Spec-driven-ui review

Implementation does not exist yet; the review checks the design against the spec pipeline.

| Checklist item | Result | Resolution |
|---|---|---|
| No new hand-written route pages for org UI | Pass | Platform onboarding and language panels/routes are seeded; the signup page remains a catalog component. |
| No `fetch()` in a registered catalog component | **Condition** | `SignupForm` currently calls `signup-api` directly. Adding the default field must move those calls into catalog actions; new surfaces use actions. |
| Mount load through `MountAction`/`useMountAction` | Pass | Language/settings/preference loads use mount actions. |
| Editable drafts use `loadedAt`, keyed form and `useCatalogSubmit` | Pass | Onboarding and language forms use load → draft → save. |
| Copy in flat props or seeded data | Pass | New labels are flat; admin translations come from packs. |
| New components use flat schemas | Pass | Proposed `AdminLanguageForm`, `PlatformTenantOnboarding`; the signup field extends the existing component. |
| Registry composition with no casts | Pass by design | Typed action/component registries; no `as never`. |
| Admin/editor separation | Pass | No editor code is involved. |
| Seed/route/registry coverage | **Condition** | New panels/routes, base labels and label packs must be seeded. The existing missing-string-prop merge only covers additions to published panels; new panels are new seed rows. |
| Existing published panels not structurally rewritten | Pass | The language control is a new Account panel. |
| Accessibility | **Condition** | Required selects get programmatic labels; errors use `role="alert"`; autonyms are keyboard-selectable. |
| Interactive language labels are data | Pass | Locale names come from the registry, not component literals. |

### Findings and resolutions

1. **Finding:** Adding the default field to public signup would extend a component that calls its
   signup API directly. **Resolution:** Signup capture is approved; the implementation must move
   those direct calls into catalog actions. It remains a custom catalog component, not a Forms
   product definition.
2. **Finding:** The platform console's inline create form could bypass a default. **Resolution:**
   Platform onboarding is the only create path and requires a default.
3. **Finding:** Admin-UI language could be confused with tenant default/site state. **Resolution:**
   The admin language panel has no site-default row, offers all seeded admin packs, and uses the
   platform fallback. The tenant default never controls admin UI.
4. **Finding:** Site content fallback could be confused with admin fallback. **Resolution:** Site
   content keeps the tenant `not_found`/`redirect` policy; the admin fallback is never applied to
   site content.
5. **Finding:** New panels/routes need seeding. **Resolution:** Seed platform onboarding, both admin
   language panels and the platform fallback setting with base labels; seed label packs separately.
6. **Finding:** Platform onboarding might invite no one. **Resolution:** The invitee email is optional
   and is not the operator's email; the invitee login goes to the dashboard.

**Review result:** Approved for implementation, with two implementation conditions: seed all new
panels/routes/labels/packs, and move the signup API calls to catalog actions. No code was changed by
this review.

## 5. Owner decisions (approved 2026-12-23)

1. Self-serve default is captured in **public signup**; platform onboarding also requires it. No
   tenant onboarding UI.
2. Admin UI language uses **all seeded admin packs** on both surfaces; platform admin sets a
   platform fallback language; each user has a profile preference.
3. Site locale/default choices are **independent of admin packs**; any supported site locale may be
   the tenant default.
4. Site missing-content behavior remains tenant `not_found`/`redirect`; no separate site fallback
   language in v1.
5. No onboarding add-languages step in v1; Settings → Languages remains; optional later.
6. Platform onboarding has an **optional first-admin invitee email**.
7. Platform operators retain the L85 per-tenant Languages edit.
