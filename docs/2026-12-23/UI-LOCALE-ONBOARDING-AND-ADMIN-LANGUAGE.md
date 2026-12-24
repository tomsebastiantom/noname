# UI proposal and spec-driven-ui review — locale onboarding and admin language

**Status:** Reviewed UI proposal. No code, catalog schema, layout seed or translation JSON is changed.
Awaiting owner approval before implementation.
**Date:** 2026-12-23 (America/New_York)
**Skill:** `.dsh/skills/spec-driven-ui` (read with `reference.md` and `props-contract.md`)
**Related RFC:** [RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md](./RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md)
**Terminology:** *tenant* is the customer org; *platform operator* is the operator in the platform org;
*public site* is the tenant-facing storefront.

## 1. What this UI must accomplish

The language model is **one tenant default plus one optional per-user admin override**:

- the tenant default language is the public site's default and the default for the admin UI;
- a platform operator or tenant admin can add more site languages; changing the default later uses the
  existing preview/confirm migration;
- a staff member may choose a different **admin-UI** language from their profile once that language is
  enabled for the site and has an admin label pack;
- a user's admin-UI language never changes the public site's default or unprefixed URLs.

The UI surfaces proposed here are:

1. a **platform onboarding UI** where a platform operator creates a tenant and chooses its initial
   site default language;
2. a **tenant onboarding UI** where the first tenant admin chooses the site default for a self-serve
   tenant (and can set their own admin-UI language);
3. a **language panel** in both admin surfaces for changing the per-user admin-UI language later.

The public self-serve signup form is **not** changed in v1. A self-serve tenant is created without a
site default and is not served publicly until its tenant admin completes onboarding. This keeps the
default choice in the requested tenant-admin onboarding and avoids adding a language field to the
unauthenticated signup form (which currently calls its signup API directly; see the review findings).

## 2. Surfaces and interactions

### A. Platform-operator onboarding — create a tenant with an explicit default

**Entry:** a new platform-admin panel/route for onboarding a tenant; the platform operator console's
tenant list links to it. The existing inline "New tenant slug" form either becomes a link to this
onboarding or gains the required language field. There must not be two creation paths where one can
skip the language.

**Proposed form** (single panel, two sections):

```
Onboard a tenant

Tenant slug             [ yogastore                  ]
                        Lowercase letters, digits and single dashes.

Default site language   [ Français (Canada)       ▾ ]
                        This language is used at unprefixed URLs.
                        You can add more languages later in Languages.

First admin email       [ admin@example.com          ]   optional
                        We send the owner an invitation to finish setup.

[ Create tenant ]
```

After creation:

- show provisioning progress and the invite result;
- keep the operator on the panel until the tenant is created, with a link to the tenant's
  **Languages** panel and the tenant list;
- link or redirect to the tenant admin onboarding for the invited owner.

The operator's own admin-UI language is handled separately by the language panel; it does not choose
the tenant admin's personal admin-UI language.

### B. Tenant-admin onboarding — first login after self-serve signup

**Entry:** the owner's signup/invite login link lands on the onboarding admin panel. The route is
seeded for tenant admins (owner/tenant-manage permission) and is not a hand-written client route.
The public site is not served while the tenant is pending onboarding.

**Proposed first-run panel:**

```
Set up your site

Your public site is not live yet. Choose its default language to continue.
You can add more languages later in Settings → Languages.

Site default language   [ Français (Canada)       ▾ ]
                        Every unprefixed URL will use this language.

Admin language          [ Use site default        ▾ ]
                        Only changes your admin interface.
                        Available after a language has an admin pack.

[ Continue to dashboard ]
```

- The **site default language** is required while the tenant is pending. On save, the tenant
  settings get the explicit default and the site becomes live.
- **Admin language** is the signed-in user's preference. It is optional; "Use site default" leaves
  the profile without an override. The selector is shown only when at least two eligible admin
  languages exist; otherwise the base admin pack is used.
- Additional site languages are intentionally a link to **Languages** rather than a second full
  language editor in onboarding. This keeps the first-run panel focused and uses one authority for
  adding/removing locales.
- If the tenant was created by a platform operator with a default already set, the site default is
  shown read-only for confirmation; the admin can still choose their admin-UI language and continue.
  The onboarding must not bypass the later default-change migration by silently replacing an
  existing default.
- After completion the panel navigates to the admin dashboard. The onboarding route is not a
  permanent navigation item; if a tenant still needs setup, the first-login link and the admin
  manifest keep it reachable.

### C. Admin-UI language panel — later changes in either admin surface

**Entry:** a new seeded admin panel in the **Account** section (tenant surface) and a corresponding
panel in the platform console. It is a separate panel rather than a new child inserted into the
already-published account panel; that avoids a structural migration of published operator-edited
panels.

**Proposed content:**

```
Admin language

This changes only the language of your admin interface. It does not change
your public site's default language.

Site default            Français (Canada)
Your admin language     [ Use site default        ▾ ]

Available languages come from the languages enabled for this site that
have an admin translation pack.

[ Save language ]
```

- That sample is the tenant-admin version. The platform-console version has no `Site default` row
  and no "Use site default" option; its selector uses all seeded admin packs and clearing the
  preference returns the platform base pack.
- "Use site default" means no per-user override; the effective language is the tenant default.
- The options are the tenant-enabled languages that have an admin label pack. The selector is shown
  only when there is more than one eligible option; with one option the panel can show a concise
  read-only state.
- Saving changes only the user's profile preference. It refreshes the admin labels/manifest for that
  user. Other users and the public site are unchanged.
- The platform console's eligible packs are all seeded admin packs, independent of any tenant's
  enabled site languages and of the platform org's public-site locales. The platform console has
  no tenant context; its user preference does not enable/disable any tenant site language or have a
  site-default row.
- The existing per-tenant **Languages** form is a separate control: a platform operator can edit a
  selected tenant's locales/default there, and a tenant admin can edit only their own tenant. There
  is no global language enable/disable or default. The RFC's Q10 asks whether platform operators
  should retain that per-tenant edit access; the console language preference never changes it.

### D. How a user reaches onboarding

- **Self-serve:** the signup's post-verification login link targets the onboarding panel after the
  tenant exists. The owner is the first tenant admin.
- **Platform-created:** the operator's onboarding invites the owner; the invitation login link targets
  the onboarding panel. If the operator already set a default, the first-run panel confirms it.
- **No hidden mandatory page:** the onboarding route is seeded and reachable by link; the public site
  is gated on the site-default state, not on a client-only redirect. A client redirect is a
  convenience, not the enforcement.

## 3. Copy and translation

- All new component copy is flat props at the top level (`title`, `description`, `siteDefaultLabel`,
  `siteDefaultHint`, `adminLanguageLabel`, `saveLabel`, `savedMessage`, …). No `config`/`labels` split
  and no user-visible strings in TSX.
- Onboarding panel labels are seeded in the admin registry/layout seed like every other admin panel.
- Admin UI copy is translated by **platform-owned admin label packs** keyed by the panel/element/prop
  names; the user will seed the translation JSON later. The labels remain flat props after the
  effective pack is merged into the panel spec.
- The first-run onboarding can run on the base (source) admin pack before the tenant has a default.
  This is the admin UI's source language, not a tenant default. Once the tenant default has an admin
  pack and the user has an eligible preference, the admin UI uses that pack.
- Language choices are displayed as autonyms (for example `Français (Canada)`), so a user can
  recognise a language even when the surrounding onboarding is still in the base language.
- The public signup page and public-site content are outside the admin-UI translation scope in this
  proposal.

## 4. Spec-driven-ui review

This review applies the skill's build checklist to the proposed surfaces. The implementation does
not exist yet; "pass" means the design is compatible, not that code has been written.

| Checklist item | Result | Design resolution |
|---|---|---|
| No new hand-written route pages for org UI | Pass | Onboarding and language UIs are new admin panels/routes seeded through the admin registry. The tenant onboarding route is a manifest route, not a new client page. The public signup is unchanged. |
| No `fetch()` in a registered catalog component | Pass (new surfaces) | Onboarding and language forms emit catalog actions; handlers load/save and write `$state`. The existing public signup is deliberately not changed, so this proposal adds no new direct calls there. |
| Mount load: `MountAction`/`useMountAction`, never `[execute]` in an effect | Pass | Language options, setup state and current preference load through a mount action. Inline update handlers use a stable action. |
| Editable draft panels: `loadedAt`, `key={loadedAt}`, `useCatalogSubmit` | Pass | Both onboarding and language forms are load → local draft → save flows. The parent keys the inner form by the loaded timestamp; save/pending/error use the shared submit hook. |
| Copy in flat props or seeded layout data, not TSX | Pass | New component schemas are flat. New panel labels are seeded in the admin registry. Localized admin copy comes from seeded label packs, not TSX lookups. |
| New catalog components: flat `z.object` props | Pass | Proposed: `PlatformTenantOnboarding`, `TenantLanguageOnboarding`, `AdminLanguageForm` (names are working names). Each takes flat props. |
| Registry composition — no `as never`/`as any` at `defineRegistry` | Pass by design | New actions merge into the typed action map; component and action registries stay typed. Any mismatch is fixed in the declaration, not cast. |
| Admin/editor separation | Pass | No editor code or imports are involved. |
| Seed/route/registry coverage | Conditional | New panels, routes, labels and admin label packs must be seeded. The existing label-props merge helps label additions to old panels, but a new panel/route is a new seed row. |
| Existing published panels must not be structurally rewritten | Pass | The language control is a new Account panel, not a child inserted into the already-published account panel. |
| Accessibility | Conditional | Required selects get programmatic labels, `aria-invalid`/`aria-describedby` on errors; errors use `role="alert"`; the autonym list is keyboard-selectable; the long "this does not change your public site" copy is associated with the control. |
| Interactive language labels are data | Pass | The actual languages/names come from the platform's locale registry and available packs, not component literals. |

### Findings and resolutions

1. **Finding:** Adding the default-language field to the existing public signup form would extend a
   component that currently calls its signup API directly, and would create a second place (after
   tenant onboarding) for choosing a site default.  
   **Resolution:** Keep public signup as email + slug. For self-serve, the tenant admin onboarding
   owns the initial site-default choice. The RFC records the alternative (collect at signup) as an
   open question. The signup page is a product-owned layout plus a bespoke catalog component, not a
   tenant Forms-product definition; it is not made tenant-configurable by adding JSON fields.
2. **Finding:** Inserting an admin-language selector into the published `admin_account` panel would
   require a structural change to already-published, operator-editable admin panels.  
   **Resolution:** Seed a new Account-section language panel (and a platform-console equivalent).
   The language selector is not spliced into the existing account panel.
3. **Finding:** The platform console's existing inline tenant-creation form could create a tenant
   without a default.  
   **Resolution:** Make platform onboarding the canonical create path and require a default language
   in the platform create contract. The inline form, if retained, must require the same language.
4. **Finding:** Admin label JSON is not yet seeded; the first-run panel still needs readable copy.  
   **Resolution:** Treat the base admin label pack as the source language for bootstrap. The
   translation packs are additive platform data. The selector has nothing to offer until at least
   one alternate pack exists.
5. **Finding:** A user-facing "admin language" could be mistaken for a change to the public site's
   language.  
   **Resolution:** Label the form as admin-interface-only; on a tenant surface show the site default
   read-only; the platform console has no site-default row. Do not use a tenant-wide default field
   in this panel.
6. **Finding:** Onboarding can disappear if the invite/login redirect is missed.  
   **Resolution:** The invite/login link targets onboarding; the persisted site-default gate keeps
   the public site unserved until setup. A discoverable dashboard reminder remains an owner decision
   for the first UI milestone.
7. **Finding:** The platform console serves many tenants, so its own admin-UI language could be
   confused with a tenant's site languages or the platform org's public-site locales.
   **Resolution:** The platform console selector uses all seeded admin packs and has no tenant
   context. The per-tenant Languages form remains a separate control (platform operator: any
   selected tenant; tenant admin: own tenant only). There is no global language toggle/default, and
   the console language preference never enables/disables a tenant language.

**Review result: conditional pass.** The proposed UIs fit the spec pipeline. The conditions are
seeding the new panels/routes/labels and label packs, keeping the public signup untouched, and
implementing the profile preference as an override rather than a second default. No code was
written for this review.

## 5. UI decisions the owner should confirm

1. Self-serve default is captured in **tenant-admin onboarding**, not in the public signup (recommended).
2. The admin language selector is a **separate Account panel** on both surfaces (recommended) rather
   than a new child in the published account panel.
3. Platform onboarding is a dedicated panel/route and replaces the unqualified inline create path
   (recommended).
4. Additional site languages are added in **Languages**, not in the first-run onboarding; the
   onboarding links there (recommended).
5. The onboarding copy uses the base admin label pack until the tenant has an admin pack/default;
   translation JSON seeding is a follow-up data deliverable.

**Owner resolution (2026-12-23):** the platform console's own admin-UI language uses **all seeded
admin packs**; it is not gated by any tenant's enabled site languages or by the platform org's
public-site locales. The existing per-tenant Languages form is a separate control, not the console
language preference. Q10 remains open on whether platform operators retain that per-tenant edit
access.
