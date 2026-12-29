# UX-GEN-06 — page frame and width: OSS research and a fit for Noname

**Status:** research and recommendation; the owner decision below superseded the two-mode
recommendation and the implementation is carried by `9fa4d2de` + `56074db4` /
`WALK-L145-PAGE-FRAME.md`.
**Date:** 2026-12-28.
**Baseline:** `main` at `a0fdd487` / docs `6059d24e`.
**Post-research owner decision (implemented):** one full-width page frame for **all** tenant and
platform admin pages; no reading mode and no page-kind map. Header actions and toolbars use shell
slots supplied by the page components. The two-mode discussion below is retained as the research
record, not as the shipped policy.
**Question:** how do mature open-source admin shells handle page width, header actions and
toolbars, and what is the right shared page frame for our spec-driven admin?

## 1. Our current situation

- `AdminShell` already renders the single page header (`AdminPageHeader`: title + description)
  from the panel's first titled element (`panelChromeFromSpec` / `mergeAdminShellWithPanelChrome`).
  Page-level components do not render their own title or description (the 2026-12-28 page-chrome
  ownership change).
- `AdminPage` is a content-only width wrapper (`max-w-[1600px]` for `wide`, `max-w-3xl` for
  `reading`). Only `AccountPage` (platform account) and `AccessAdmin` use it.
- **The header is outside any measure.** A page that wraps only its content in `AdminPage`
  leaves its title and description at the full shell width. It is not a complete page frame.
- Page components set their own widths. Examples: `AdminHome` (`max-w-4xl`), `AgentReviewQueue`
  (`max-w-6xl`), `AgentRunWorkspace` (`max-w-5xl`), `AgentCreateComposer` (`max-w-4xl`),
  `FeatureFlagsAdmin`/`FlagDetail` cards (`max-w-4xl`), `AuthSettingsForm`/`SiteLocalesForm`/
  `AccountAdminForm` cards (`max-w-3xl`), `PlatformTenantOnboarding` (`max-w-2xl`). Some
  `max-w-*` uses are legitimate inner text/dialog/card measures; the inconsistency is at the
  page-frame level.
- Page-level actions and toolbars live inside page components because they depend on the
  page's data, loading state and permissions. The shell header currently has no action slot.
- Panels can contain several sibling page components. The tenant My-account panel, for example,
  has `AccountAdminForm`, `AccountNotificationPrefsForm`, `DisplayLanguageForm` and
  `AccountSecurityForm` as siblings. **OrdersAdmin** is an extension component in
  `packages/extensions`, not the client package, so it cannot use a client-only `AdminPage`
  wrapper as its frame.
- The shell already wraps every route, including extension and multi-component pages, and keeps
  the header/sidebar stable during the deferred panel swap.

## 2. What mature open-source admin shells do

| Project | Evidence | Pattern and trade-off |
|---|---|---|
| **Shopify Polaris** | [Page component](https://github.com/Shopify/polaris/blob/main/polaris-react/src/components/Page/Page.tsx), [Page docs](https://polaris.shopify.com/components/layout-and-structure/page) | The **Page** component is the outer wrapper: title, primary/secondary actions, action groups, header. It exposes `fullWidth` (remove normal max-width) and `narrowWidth` (single unified task). Default is a constrained page; data surfaces can opt out. It explicitly supports placing a primary action in page content when the header is not the best position. |
| **Sentry** | [Layout source](https://github.com/getsentry/sentry/blob/master/static/app/components/layouts/thirds.tsx), [PR #101607](https://github.com/getsentry/sentry/pull/101607) | Layout primitives own the frame: `Page`, `Header`/`HeaderContent`/`HeaderActions`, `Body`, and `Main` with `twothirds`, `full` and `full-constrained` widths (`full-constrained` wraps in a 1440px container). The PR explicitly recognized that only settings pages, alert creation/edit forms and some onboarding content need a width restraint. Data pages remain full width by default. Actions have a first-class header slot. |
| **Grafana** | [Global page styles](https://github.com/grafana/grafana/blob/main/packages/grafana-ui/src/themes/GlobalStyles/page.ts) | The shell's `.page-container` provides the page width and adds a `maxWidth` (theme xxl) with auto margins only at a computed large breakpoint; a `.page-full` variant exists. Page heading and action-bar classes live in the shared page styles. This is the central-cap model: one global decision, with a full variant rather than a new number on every page. |
| **Elastic EUI** | [EuiPage source](https://github.com/elastic/eui/blob/main/packages/eui/src/components/page/page.tsx), [EuiPageTemplate source](https://github.com/elastic/eui/blob/main/packages/eui/src/components/page_template/page_template.tsx), [docs](https://eui.elastic.co/docs/layout/page-components/) | `EuiPage` takes `restrictWidth` (`true` centers at 1200px); the component defaults to `false`, while `EuiPageTemplate` defaults to `true` and propagates that setting to its header and sections. Header, sidebar and sections share one template since they read the same context. One template setting controls every region. |
| **React-Admin** | [Layout source](https://github.com/marmelab/react-admin/blob/master/packages/ra-ui-materialui/src/layout/Layout.tsx), [ContainerLayout docs](https://github.com/marmelab/react-admin/blob/master/docs/ContainerLayout.md) | The default open-source Layout content has no max width (it fills the available area). A separate `ContainerLayout` for applications with few resources offers an opt-in centered container with `maxWidth` (default `md`, or `false` for full screen). Width is a layout choice, not a form/card choice. |
| **Supabase design system** | [PageContainer](https://supabase-design-system.vercel.app/design-system/docs/fragments/page-container) | Four explicit page sizes: **small 768px, default 1200px, large 1600px, full (no max)**. Guidance: small/default for most pages; **full for dense experiences such as logs, code, editors, charts and tables**. This is the closest match to our data-vs-reading problem and explains why one global number is not enough. |
| **GitLab Pajamas** | [Layout](https://design.gitlab.com/product-foundations/layout/) | Page = application chrome + panels + content containers; chrome is the constant foundation, panels adapt. Content containers are for grouping; avoid nested boxes; content inside panels responds to its actual width (container queries), not just the viewport. |
| **Atlassian grid** | [Applying grid](https://atlassian.design/foundations/grid-beta/applying-grid/) | Fluid grids are recommended for **information-dense pages** (boards, tables) to use screen real estate; fixed, centered grids for content-focused pages because long line lengths hurt readability. |
| **Shopify engineering** | [Remixing Shopify's Admin](https://shopify.engineering/remixing-admin) | At 101 teams and ~1,000 routes, per-team patterns diverged (different loading states, duplicate data requests, separate route truths). Route manifests gave one source of truth for routes, titles, eligibility and descriptions, and loading became a platform-owned consistent experience. The relevant lesson for us is **common frame/data from the platform, not repeated by every page**. |

## 3. What the evidence agrees on

1. **The page wrapper/layout owns width and frame.** Page content and cards should not pick
   page-level widths.
2. **There is more than one mode.** Data-dense pages get full/fluid space; content-focused forms
   and settings get a constrained column. Typical constrained numbers are 768/1200/1440/1600
   depending on the system; full/no-max is a deliberate mode for tables/logs/editors.
3. **A frame covers header + content, not just content.** Polaris, Sentry, EUI and Grafana all
   put the title/actions and the body inside the same page template. A width wrapper around
   content alone leaves a disconnected full-width title.
4. **Page actions belong in a layout-level slot, but not every action must live in the header.**
   Polaris explicitly supports a primary action in content when that is the better flow; the
   frame still provides the header slot and label/structure conventions.
5. **Centralize the common rule and enforce it.** Shopify's route-manifest experience is the
   cautionary tale for per-page drift at scale.

## 4. What is different about Noname's architecture

| Our constraint | Consequence for the design |
|---|---|
| The panel layout spec already owns title/description; the shell renders the single header. | Do not return the header to each page component (would reopen the duplicate-chrome problem). The shared frame belongs at the shell/page-layout boundary. |
| Panels can contain multiple components (tenant account) and extension components (`OrdersAdmin`). | A rule that depends on each page component importing `AdminPage` cannot cover the whole page: it misses sibling cards and extension-owned pages. Shell-level framing covers all of them automatically. |
| Page actions/toolbars depend on local state, loaded data and permissions. | The shell cannot derive them from `title` props. If actions are to sit in the header, the frame needs an explicit slot filled by the page component (or the spec needs action nodes and validation). Keep page logic where it is; pass only the rendered actions into the frame. |
| The manifest/page renderer is already data-driven; the first titled page component type is known to the shell's chrome merge. | A typed page-kind map can classify frames once, with a test; or the panel spec can carry the page kind. A map is the smallest change for two modes; the spec field is cleaner if page templates become configurable/more varied. |
| One shared `AdminShell` already contains sidebar, top bar, page header and content for every route. | This is the natural place to own width and header alignment. It also stays stable while a panel swaps. |
| Extensions are separate packages and should not import the client's presentational component. | The frame must be applied outside the page component (shell) or through a shared layout package; extension pages get it for free. |
| Admin UI labels are localized flat props; new UI chrome adds label/schema/seed work. | Width/frame needs no new labels. Action/toolbar slot content already has its own labels. Avoid creating a new generic "toolbar" vocabulary unless it is genuinely shared. |

## 5. Options and fit

| Option | Advantages for Noname | Drawbacks for Noname |
|---|---|---|
| **A. Each page component adopts `AdminPage`** | Local, explicit, incremental; no shell/schema change; action content stays local. | Misses extension pages and multi-root panels; every page must remember; the header stays outside the measure; the path reproduces the current drift. Notes pages already show how easy it is to miss. |
| **B. Shell owns the frame; page kind is classified centrally (recommended)** | Covers every panel/route including Orders and multi-component account; aligns header + content; one place to test/change; no new labels; page content can stop setting page widths. | Needs an explicit page-kind classification and a guard (reading pages listed, default wide); header actions still need a slot; a code map is not design-data to a future tenant/AI editor. |
| **C. Panel spec declares its page kind/frame** | Fits spec-driven UI: layout intent sits with title/description; manifest can carry it; extension panel specs would be included; validation/test can be data-driven. | Requires panel-spec schema/seed/reset work and updating every panel definition; more surface now than two width modes justify; potential for stored specs to say a kind the component does not implement. |
| **D. One global width for all admin pages** | Simplest; immediate consistency; matches Grafana's central cap / EUI template default. | Squeezes dense routes/content/forms/workflow/agents/observability tables and editors; or if made wide, makes forms/prose too long. Wrong fit for our mixed data and settings surfaces. |
| **E. Three or more fixed tiers everywhere** | Explicit and expressive (Supabase offers small/default/large/full). | More decisions to make per page; needs rules and maintenance; two modes already cover our current surfaces. A third `full` is only justified when genuinely dense tables/editors need the extra space. |

## 6. Recommendation

### 6.1 Frame

Use **Option B now**, with **Option C as the later refinement** if page variants become
user/config-driven:

- `AdminShell` owns one page frame that wraps the **page header and the content together**.
  Do not apply width only inside content.
- Keep title/description ownership in the panel spec/shell; this is our equivalent of Polaris's
  Page wrapper, EUI's PageTemplate and Sentry's layout primitives.
- Default mode: **wide = full available canvas** for data/list/detail surfaces (no local page
  max-width). This follows Sentry's `full` default, EUI's unrestricted default, React-Admin's
  full-width default and the "full for dense tables/editors" guidance. If ultra-wide readability
  needs a ceiling later, add one global design-token ceiling (Grafana-style) or a third `full`
  variant; do not let each page pick a number.
- Other mode: **reading = `max-w-3xl`** for single-column forms/simple settings. This matches our
  existing `AdminPage` reading value and keeps one readable form column.
- Classify reading pages explicitly (e.g. account, auth settings, site domain/locales, platform
  fallback/onboarding, agent create/policy, no-access), default everything else to wide. This is
  a small typed map in the client layout layer, covered by a test that every panel's page type is
  classified. Extension pages default to wide, which fits Orders; if an extension needs reading
  later, the map or a spec field can support it.
- Remove page-root `max-w-*` widths on pages that use the frame. Keep only genuinely local
  measures (prose, dialogs, inner cards/forms that are intentionally narrower within a wide page).
- Guard in tests: page-kind map complete; shell frame class for wide vs reading; no page-chrome
  component reintroduces a page-root max-width/page title; representative component tests for
  header/content alignment; live check at desktop and 375px.

### 6.2 Header actions and toolbar

- Do not tie the width fix to moving every action into the header. Polaris explicitly permits a
  primary action in page content; any action that is a save at the foot of a form should stay
  there.
- Add an **explicit optional slot** on the frame for page-level primary/secondary actions. Because
  permissions and disabled state live in the page component, the slot must be populated by the
  page component (a small context/portal above the header, or a supported frame child), while the
  title/description remain spec-owned. Use it first on pages that already have a clear top-level
  primary action.
- A toolbar (search/filters) is page-specific data interaction. It can use a shared row component
  inside the frame, but the controls should remain with the page that owns their state. A generic
  spec-driven toolbar is a separate job (L146 list state machine / L145+ flows) and should not be
  invented here.
- If the header-action slot proves too invasive, ship width/alignment first and record header
  action placement as the remaining UX-GEN-06 piece; do not claim the whole row complete until
  the action/toolbar conventions are in place.

### 6.3 Why this fits our architecture specifically

- **One shell for all routes**: the frame applies to tenant, platform, extension and multi-root
  pages without importing a client wrapper into each component or extension.
- **Header and content share the measure**: unlike the current content-only `AdminPage`, the
  page's title/actions and body line up at the same edge, which is what a page frame means in
  Polaris/EUI/Grafana/Sentry.
- **Spec-driven page copy survives**: title/description remain panel-data-owned; frame is layout
  behavior, actions stay page-owned with their state and permissions.
- **Small immediate migration**: the classification and shell change are central; removing the
  conflicting page-root widths is limited to the data pages that currently cap themselves.
  Reading pages already have narrow content; they become consistent rather than gaining new
  numbers.
- **Evolvable**: if more page kinds (for example, a full-bleed editor) or configurable page
  templates arrive, promote the classification from the client map to the panel spec/manifest
  (Option C) with the same two/three modes. We do not need that schema cost to fix the current
  inconsistency.

## 7. What not to do

- Do not keep adding `AdminPage` wrappers only around individual content components and call the
  frame done; it misses the header and cannot cover multi-component/extension pages.
- Do not reintroduce page titles/descriptions inside components to get a local header.
- Do not put all actions into the shell by default; keep content actions where the flow calls for
  them (Polaris says the same). Do not force Save buttons from a form footer into a header.
- Do not choose one fixed 1200/1440/1600 width for a dashboard, a dense table and a form alike.
- Do not let every page keep a `max-w-*` class as its real width policy; that is the drift this row
  is removing.

## 8. Open choices for the owner before implementation

1. **Wide cap:** full available canvas (recommended, matches "full canvas" and Sentry/EUI
   defaults) vs a global high ceiling (e.g. 1600px, matching our current `AdminPage` wide and
   Grafana's capped page container). Either is defensible; the frame must own it centrally.
2. **Header-action scope now:** implement the frame/width first and add the action slot in a
   follow-up commit, or do both in the same L145 change. This is the main scope decision; the
   toolbar should stay with page data.
3. **Classification mechanism:** typed page-kind map now (recommended) vs panel-spec field
   (cleaner long-term, more schema/seed work now).

## 9. Sources

- Shopify Polaris — [Page source](https://github.com/Shopify/polaris/blob/main/polaris-react/src/components/Page/Page.tsx),
  [Page docs](https://polaris.shopify.com/components/layout-and-structure/page).
- Sentry — [Layout wrappers source](https://github.com/getsentry/sentry/blob/master/static/app/components/layouts/thirds.tsx),
  [PR #101607](https://github.com/getsentry/sentry/pull/101607),
  [design-system layout primitives](https://github.com/getsentry/sentry/blob/b6c422055bf4c70f4bb9bacee8ab91839df21807/.agents/skills/design-system/SKILL.md).
- Grafana — [Global page styles](https://github.com/grafana/grafana/blob/main/packages/grafana-ui/src/themes/GlobalStyles/page.ts).
- Elastic EUI — [EuiPage source](https://github.com/elastic/eui/blob/main/packages/eui/src/components/page/page.tsx),
  [EuiPageTemplate source](https://github.com/elastic/eui/blob/main/packages/eui/src/components/page_template/page_template.tsx),
  [page components docs](https://eui.elastic.co/docs/layout/page-components/).
- React-Admin — [default Layout](https://github.com/marmelab/react-admin/blob/master/packages/ra-ui-materialui/src/layout/Layout.tsx),
  [ContainerLayout](https://github.com/marmelab/react-admin/blob/master/docs/ContainerLayout.md).
- Supabase Design System — [PageContainer](https://supabase-design-system.vercel.app/design-system/docs/fragments/page-container).
- GitLab Pajamas — [Layout](https://design.gitlab.com/product-foundations/layout/).
- Atlassian Design System — [Applying grid](https://atlassian.design/foundations/grid-beta/applying-grid/).
- Shopify Engineering — [Remixing Shopify's Admin](https://shopify.engineering/remixing-admin).
