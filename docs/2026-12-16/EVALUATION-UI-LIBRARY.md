# UI library evaluation — 2026-12-16

Snapshot: 2026-12-16, working tree at `C:\Workspace\noname`, HEAD `113302fb` plus concurrent uncommitted lane changes. All counts and file references below were re-read from that tree on 2026-12-16 between 13:46 and 13:57 America/Toronto. Older audits (for example the closed `docs/2026-11-25/eval/01-ui.md`) were background only and were not used as current truth.

Status: research only. No application code, dependencies, lockfile, layouts, or releases were changed. I read the repo and the linked library docs/registry metadata; I did not install the libraries, build a prototype, run the test suite, or do a visual/browser check.

Question: Noname's UI still looks dated. Could a new UI library (Astryx, Chakra UI, Aceternity UI; MUI also mentioned) modernize it? How would that fit the spec-driven UI architecture?

This file was first written after evaluating the three libraries the owner linked. A later pass on the same day widened the search to other established open-source React libraries (see "Wider open-source scan"). Npm metadata and GitHub stats in the wider scan were read on 2026-12-16 (about 14:05 America/Toronto). **Correction after owner feedback at 14:07:** the first wider pass ranked partly by how little it would disturb the existing Tailwind/React stack. That was the wrong priority. Tailwind is an implementation detail, not a requirement of the product; migration cost is a cost, not a reason to reject a better-looking system. The ranking below is design-first. The cost-weighted table further down is kept for its facts and cost estimates only.

## Bottom line

- **Design-first shortlist: Astryx, HeroUI, Mantine.** Astryx is the most distinctive, coherent and complete modern design language (200+ components, Meta design system), so it is the first one I would look at for looks; the reservation is maturity — it is public Beta. HeroUI is the most design-forward established OSS option (31.4k stars, theme builder, React Aria accessibility, modern visual defaults) and a close alternative. Mantine is the strongest mature, broad library (32.1k stars, 120+ components, 70+ hooks) but its default look reads more neutral/product-utility than distinctive. None of these needs to keep Tailwind: Astryx uses StyleX/precompiled CSS, Mantine uses its own CSS, and HeroUI's Tailwind dependency is just implementation.
- **Chakra UI is the safer, more established fallback, but a weaker reason to switch just for looks.** It is mature (3.38.0), MIT, and has good tokens/recipes; however v3 is still Emotion-at-runtime and has no official json-render binding, so Noname would own the full adapter. Swapping only for a visual refresh would leave two styling engines (Tailwind + Emotion).
- **Radix Themes is a polished, restrained smaller option; daisyUI is a pure-CSS theme refresh; Aceternity UI is an accent only.** Radix Themes is already in the same Radix family the app uses but has fewer complex components and slower release cadence. daisyUI has 43k stars but no React component logic/accessibility. Aceternity's 118+ free components are copy-paste Tailwind + Motion landing-page blocks, not a dense-product system.
- **Do not add several libraries at once.** Pick one design system, one token source, and migrate surface by surface.
- **Most important finding: the library is not the whole cause of the dated look.** Noname already sits on a modern-enough stack (Tailwind 4 + shadcn-style components + React 19). The default theme is the old light-only shadcn palette, the legacy base blocks use hard-coded inline px/hex styles, and the default home is two text blocks. Without fixing those, a new library will modernize only the screens touched by it.
- **Vision-enabled check (16:45 ET):** the live home/docs captures support that order — Astryx looks the most distinctive/premium, HeroUI the friendliest modern alternative, and Mantine the most conventional of the three. The latest shadcn/ui site also looks far more current than Noname's inherited theme. See "Visual check" below for the contact sheets and observations.

## Current state — measured from the repo

### Stack

- React 19.2.7, Rspack + SWC loader, Tailwind CSS 4.3, `@json-render/core|react|shadcn` 0.20.0 (`packages/client/package.json`, `packages/client/rspack.config.mjs`).
- json-render drives every org-facing page: URL → layout document → edge schema → `<Renderer>` registry.
- No root theme provider and no StyleX plugin configured today.
- Tailwind 4 is imported by `packages/client/src/index.css:1-2` (`@import "tailwindcss"` + config). The Rspack CSS rule uses `postcss-loader`; TSX is compiled by `builtin:swc-loader`.
- I found no dark-mode token overrides: `index.css` defines only light `:root` variables (lines 8-28), although `tailwind.config.ts` sets `darkMode: "class"`.

### Three visual styles coexist

1. **Renderer vocabulary — `@json-render/shadcn` 0.20 (36 component types)**  
   Card, Stack, Grid, Separator, Tabs, Accordion, Collapsible, Dialog, Drawer, Carousel, Table, Heading, Text, Image, Avatar, Badge, Alert, Progress, Skeleton, Spinner, Tooltip, Popover, Input, Textarea, Select, Checkbox, Radio, Switch, Slider, Button, Link, DropdownMenu, Toggle, ToggleGroup, ButtonGroup, Pagination.  
   Used in `packages/client/src/platform/registry.ts:59`, `packages/client/src/editor/registry.ts:42`, and their schemas come from `@json-render/shadcn/catalog` in `packages/catalog/src/index.ts:9` / `catalog-schemas.ts:1`.
2. **8 hand-rolled shadcn-style primitives** in `packages/client/src/components/ui/`: alert, badge, button, card, input, label, separator, table.  
   **79 files under `packages/client/src` import these** (measured via Select-String), mostly admin and editor chrome. They are styled with Tailwind classes + CVA + Radix Slot.
3. **Legacy inline-styled base blocks** in `packages/client/src/core/components.tsx`: `GridBase`, `StackBase`, `TextBase`, `ButtonBase`, `ImageBase` use fixed px and hex (`#000`, `#666`, `#888`, `borderRadius: 6`, `padding: 24`). These are still used by the default layouts.

### Sizes / blast radius (approximate, from source scan)

- `packages/client/src`: 181 `.tsx` files, 38,297 TSX lines, 7 `.css` files (1,690 lines). (Includes tests; counts are a scale indicator, not a precise change estimate.)
- `packages/client/src/admin/registry.ts`: 36 admin component entries.
- Default home (`packages/layout-defaults/src/specs.ts:108-129`) is still `StackBase` → `TextBase` "Welcome" + one body sentence. Default layouts mix those legacy base blocks with the custom admin component types.
- Tailwind classes are used widely in admin/editor TSX; only 7 CSS files exist. A full library swap therefore touches far more than the 8 primitives.

### Constraints any migration must respect

- **Spec-driven rule:** org-facing UI renders from layout JSON + catalog, not hand-written routes. A new library must sit underneath catalog components/registries, not create a parallel hand-written admin or storefront.
- **Vocabulary is shared data:** the same 36 renderer schemas feed the client registry, the React-free `@noname/catalog`, the editor palette and eval gates. Tests pin parity (`packages/client/src/catalog-vocabulary.test.ts`, `catalog-renderer-parity.test.ts`, `no-hardcoded-copy.test.ts`).
- **Layouts are persisted.** `type` names and prop contracts in existing layout documents/seeds must keep rendering. Renaming `Button`/`Card`/etc. or changing their props without adapters would invalidate saved documents.
- **Two registries** currently spread shadcn components: platform (`surface: storefront|admin`) and editor. Both must be changed together.
- **Flat props + copy in layout props** remains binding; a UI library with slot/label-heavy APIs will need thin adapters so catalog components still expose flat props.
- **Bundle splitting matters:** admin and editor are lazy chunks; new library imports should stay per-surface and per-component where possible.

## Candidate comparison

| | Astryx | Chakra UI | Aceternity UI |
|---|---|---|---|
| What it is | Meta's open-source design system, 200+ React components, built inside Meta for 8 years, now public **Beta** | Mature accessible React component system with tokens/recipes, v3 | Copy-paste animated components/blocks/pages for Tailwind + Motion |
| Current package | `@astryxdesign/core` 0.7.27, `@astryxdesign/theme-neutral` 0.7.27 (checked 2026-12-16) | `@chakra-ui/react` 3.38.0 | Not a foundation npm package; free components plus paid All-Access/templates |
| License | MIT | MIT | Free components: free for React projects per site; Pro/All-Access is paid (from $169 one-time) |
| React / styling | React >=19, React DOM >=19, `@stylexjs/stylex` ^0.19 peer; ships pre-compiled CSS; StyleX compiler only needed for authored/swizzled StyleX source | React >=18, React DOM >=18, `@emotion/react` >=11; Emotion at runtime today, Ark UI primitives; roadmap says zero-runtime styling later | React + Tailwind CSS + Motion (`motion`/framer-motion ecosystem) |
| Default look | Modern product system: AppShell, SideNav, TopNav, command palette, chat, dense forms/tables; neutral themes + configurable themes | Clean, accessible defaults; more "standard library" than a ready-made visual language | Eye-catching hero/landing effects, animated cards/sections; not dense-product UI |
| Fit with Noname | High for a product-wide design-system swap; docs explicitly cover Tailwind v4 + shadcn/Radix migration; Tailwind bridge exists; precompiled CSS means Rspack/SWC need no StyleX build step for published components | Medium: capable, but no json-render binding; would be a custom adapter; mixing Tailwind + Emotion is possible but two styling runtimes; tokens must map to one source | Low as core; high as optional marketing surface. Mandatory Motion + hand-copied Tailwind code; no system-wide tokens/accessibility guarantee |
| Main risks | Beta / 0.x API churn (0.6→0.7 already renamed classes/data attrs), core/theme exact version lockstep, 37.93 MB unpacked core package, no official Rspack recipe found | Less differentiated visually; additional runtime CSS-in-JS; Emotion is on a long-term migration path in Chakra's own roadmap; extra provider stack (`next-themes` + ChakraProvider) | Not a component system; animation weight / reduced-motion / SSR / a11y / maintenance; paid Pro boundaries; not for admin tables/forms |
| Verdict | **Pilot first** | **Fallback** if Astryx Beta is unacceptable | **Optional accent only** (public landing pages) |

Also checked: `@mui/material` 9.6.0 (MIT, React 17–19 peer, Emotion); mature, but no reason from this review to prefer it over Astryx/Chakra for Noname's "modern, not Material" goal.

### Specific evidence

- Astryx: [home](https://astryx.atmeta.com/) ("open source design system", Beta, React 19+, StyleX, 200+ components); [getting started](https://astryx.atmeta.com/docs/getting-started); [styling](https://astryx.atmeta.com/docs/styling) (precompiled CSS — no StyleX compiler unless authoring/swizzling); [other styling libraries](https://astryx.atmeta.com/docs/styling-libraries) (Tailwind v4 recipe, layer-order warnings, Chakra/MUI token alias guidance); [migration](https://astryx.atmeta.com/docs/migration) (Tailwind/shadcn/Radix migration order).
- Chakra UI: [home](https://chakra-ui.com/), [installation](https://chakra-ui.com/docs/get-started/installation) (`npm i @chakra-ui/react @emotion/react`, Provider, Node 20 minimum, Emotion runtime + long-term zero-runtime direction).
- Aceternity UI: [home](https://ui.aceternity.com/) (200+ total, 118+ free components, 185+ blocks, Tailwind + Motion, copy/paste/MCP), [pages](https://ui.aceternity.com/pages), [docs](https://ui.aceternity.com/docs), [pricing](https://ui.aceternity.com/pricing).
- npm metadata read from registry: `@astryxdesign/core` 0.7.27 MIT (published 2026-12-16, 37.93 MB unpacked), `@chakra-ui/react` 3.38.0 MIT, `@mui/material` 9.6.0 MIT.

## Wider open-source scan

The owner asked for other well-established open-source options, not only the originally linked three. I checked 13 more packages against the npm registry and their GitHub repositories on 2026-12-16. This was still a static/docs check: no package was installed and no screenshot comparison was made. "Better looking" is subjective; the screen here is fit (React 19 / Tailwind 4 / Rspack), breadth, maturity, activity, and cost of ownership.

### Cost-weighted shortlist (superseded as a priority order by the design-first ranking above)

| Rank | Library | What it gives | Fit / caveats |
|---|---|---|---|
| 1 | **HeroUI** (formerly NextUI) | `@heroui/react` 3.2.9, Apache-2.0, React >=19, Tailwind >=4, React Aria peers; 31.4k GitHub stars, active (pushed 2026-12-15); modern themes; free Table supports sorting, selection, column resizing and virtualization; forms, dates, overlays, navigation. | **Lowest build friction:** same Tailwind v4 requirement; quick start is `npm i @heroui/styles @heroui/react` and in CSS `@import "tailwindcss";` then `@import "@heroui/styles";` (order matters). Free/Pro split: AppLayout, Command, DataGrid, Kanban and other app-level components are Pro; the free core is the OSS part. v3 is a major rewrite from v2, so pin it. No official json-render binding (same adapter work as any non-shadcn library). |
| 2 | **Mantine** | `@mantine/core` 9.9.1 + `@mantine/hooks` 9.9.1, MIT, React ^19.2.0 peer (Noname is on 19.2.7); 32.1k stars, active; 120+ components + 70+ hooks; extensions for dates, notifications, Spotlight command palette, charts, dropzone, tiptap, etc. | **Most mature and widest.** Styles are plain `.css` files (no runtime CSS-in-JS); built-in light/dark color scheme; PostCSS preset. Setup adds `MantineProvider`, `@mantine/core/styles.css`, `@mantine/hooks`, `postcss-preset-mantine` + `postcss-simple-vars` and extends the existing PostCSS config. Tailwind 4 can coexist but its reset/layers need a real browser check. Extensions are separate packages. No official json-render binding. |
| 3 | **Astryx** | `@astryxdesign/core` 0.7.27, MIT, React >=19, StyleX peer, precompiled CSS; 200+ components; Meta design system, public Beta. | **Boldest design bet, least mature publicly.** Docs explicitly cover Tailwind/shadcn migration; no StyleX compiler needed for published components; core↔theme exact version lock; 37.93 MB unpacked core; no official Rspack recipe found. Keep only as a guarded pilot. |
| 4 | **Radix Themes** | `@radix-ui/themes` 3.3.0, MIT, React 16.8–19 peer; 8.9k stars; polished theme via `<Theme accentColor grayColor radius scaling>`; dark mode; ~45 documented components in the same Radix family already used by `@json-render/shadcn`. | **Low-friction visual refresh**, one CSS import + root `<Theme>`. But component set is smaller (no data-heavy widgets/command palette), and cadence is slower (npm last publish 2026-01-31; repo last push 2026-04-11). Good if we mostly want a refined base, not a whole product system. |
| 5 | **daisyUI** | `daisyui` 5.8.3, MIT, 43k stars, Tailwind plugin; 68 components / 600+ utility classes, semantic colors, unlimited themes, pure CSS with no JS bundle. | **Best only as a theme refresh.** Works directly inside Tailwind but it is classes on HTML, not accessible React components. We would still own dialog/tab/menu behavior and testing; not a replacement for the renderer vocabulary by itself. |

### Previously linked libraries — revised verdicts

- **Chakra UI** stays a credible fallback (3.38.0, MIT, React 18/19, rich theme system) but now ranks behind HeroUI, Mantine and Astryx for this project: Emotion runtime + two styling engines and no official json-render binding give it more cost than value for a look refresh.
- **Aceternity UI** is still optional public-site decoration only. 118+ free components / 185+ blocks / 17 templates, Tailwind + Motion, copy-paste or MCP; paid All-Access. Not a foundation.
- **MUI** (`@mui/material` 9.6.0, MIT) remains a mature but heavier enterprise option; no reason found to prefer it over the new shortlist.

### Checked but not shortlisted

- **Ant Design** 6.7.4 — MIT, 100.6k stars, very mature, but 49.76 MB unpacked, 47 dependencies and an enterprise visual language; wrong cost/look direction for this goal.
- **React Spectrum** 3.47.8 (Apache-2.0, 16.1k stars, 12.72 MB), **Fluent UI React Components** 9.75.3 (MIT, 20.5k stars), **Carbon React** 1.123.0 (Apache-2.0, 9.7k stars) — all established and accessible, but large, opinionated platform design systems (Adobe/Microsoft/IBM look) with heavier setup; not the best modern default for a multi-tenant product.
- **Primer React** 38.49.0 — MIT, active, high quality, but only 4.0k stars as the standalone product and strongly GitHub-branded; smaller general-purpose fit.
- **Shopify Polaris** — latest npm 13.9.5 (2025-03-26) has a React 18-only peer; the GitHub repo is now an archived `polaris-react-archive`. Too stale for Noname's React 19 stack.
- **Base UI** 1.0.0-rc.0 — MIT, from the Radix/MUI team, but headless primitives with no built-in look; it is a "build our own design" option, not a visual refresh.

### Sources for the wider scan

- npm registry metadata (read 2026-12-16): `@mantine/core` 9.9.1, `@heroui/react` 3.2.9, `@radix-ui/themes` 3.3.0, `daisyui` 5.8.3, `antd` 6.7.4, `@adobe/react-spectrum` 3.47.8, `@fluentui/react-components` 9.75.3, `@carbon/react` 1.123.0, `@primer/react` 38.49.0, `@shopify/polaris` 13.9.5, `@base-ui-components/react` 1.0.0-rc.0.
- GitHub repo API (stars/activity/license): mantinedev/mantine 32,122; heroui-inc/heroui 31,446 (Apache-2.0); radix-ui/themes 8,937; saadeghi/daisyui 43,212; ant-design/ant-design 100,615; primer/react 3,957; adobe/react-spectrum 16,142; microsoft/fluentui 20,473; carbon-design-system/carbon 9,701; Shopify/polaris-react-archive archived.
- HeroUI: [home](https://heroui.com/), [quick start](https://heroui.com/en/docs/react/getting-started/quick-start), [components](https://heroui.com/en/docs/react/components), [Table](https://heroui.com/en/docs/react/components/table).
- Mantine: [home](https://mantine.dev/), [getting started](https://mantine.dev/getting-started/).
- Radix Themes: [getting started](https://www.radix-ui.com/themes/docs/overview/getting-started).
- daisyUI: [home](https://daisyui.com/).

### What this changes for adoption

- **Choose on the look, not on whether Tailwind stays.** The earlier pass put HeroUI first because it kept Tailwind 4; that is only a migration-cost advantage. On a design-first reading, Astryx is the most distinctive system and HeroUI is the closest established alternative; Mantine is the broadest mature option.
- **Tailwind may be removed.** If Astryx wins on visual quality, adopt its StyleX/precompiled CSS (and add a StyleX compiler only if we author StyleX). If Mantine wins, it brings its own CSS and provider. Existing Tailwind class work is rewritten either way during a real migration; keeping it is not a product requirement.
- **Migration cost still matters, just second.** HeroUI is the cheapest to try because it keeps Tailwind 4; Mantine adds a provider + PostCSS setup; Astryx adds Theme + CSS layers and the core/theme version lockstep. These are execution costs, not reasons to pick a look we do not like.
- **Cost-weighted fallback view (if design cannot be judged without a browser):** HeroUI first, Mantine second, Astryx third. Use it only as a tie-breaker after a visual bake-off.
- The earlier four-phase plan still applies whichever library wins: spike one shell/table/form in light+dark; wrap the 8 local primitives behind their existing APIs; map the 36 renderer types by adapter while keeping stored layout names/props; then remove old layers. Only the library-specific setup block changes (see below).
- The earlier four-phase plan still applies whichever library wins: spike one shell/table/form in light+dark; wrap the 8 local primitives behind their existing APIs; map the 36 renderer types by adapter while keeping stored layout names/props; then remove old layers. Only the library-specific setup block changes (see below).

### Library-specific setup notes

- **HeroUI:** `npm i @heroui/styles @heroui/react`; in the main CSS add `@import "tailwindcss";` then `@import "@heroui/styles";`. Quick start states React 19+ and Tailwind v4 requirements. Verify the style import order survives Rspack's CSS hoisting, as with Astryx.
- **Mantine:** `npm i @mantine/core @mantine/hooks`; dev deps `postcss-preset-mantine postcss-simple-vars`; add both to the existing PostCSS config (currently only Tailwind); import `@mantine/core/styles.css`; wrap the root in `MantineProvider`. Additional packages (`@mantine/dates`, `@mantine/notifications`, `@mantine/spotlight`, etc.) are imported only where used.
- **Radix Themes:** `npm i @radix-ui/themes`; import `@radix-ui/themes/styles.css`; wrap the root in `<Theme>`. Lowest setup cost among the new shortlist, smallest component surface.

## Visual check — vision-enabled pass, 2026-12-16 ~16:45 ET

I previously said I could not view screenshots. After the owner enabled an image-capable model, I checked the pages with vision: the DSH sidebar-browser screenshot tool worked (it reads the active tab; the tab at that moment was shadcn/ui "Pagination" — `https://ui.shadcn.com/docs/components/base/pagination#`), and I also captured the live pages in headless Chromium at 1440×1000. I viewed the existing Noname admin screenshot from 2026-12-14 as the baseline.

Evidence:

- [Six homepages — contact sheet](evidence/UI-LIBRARY-homes-2026-12-16.png)
- [Six Button docs pages — contact sheet](evidence/UI-LIBRARY-buttons-2026-12-16.png)
- [Noname admin baseline — 2026-12-14](evidence/UI-LIBRARY-noname-admin-before.png)

What I actually saw (light theme, default library look):

- **Astryx — the most designed and premium of the six.** Home: warm cream background, a huge cobalt geometric wordmark, big rounded display type, a pastel yellow/pink glow, and floating product/chat/checkout cards with soft shadows. Button docs: black primary, pale-gray secondary, ghost, and soft red destructive buttons with medium rounded corners on a clean white page. It reads brand-led and editorial rather than "admin template". Its component controls themselves are restrained, not flashy — the premium feel comes from typography, spacing, warm neutral surface and coherent details.
- **HeroUI — friendly, modern, consumer-SaaS.** Home: near-white background, very large black/gray headline with small playful robot/phone icons, black pill CTA, blue/purple gradient Pro promo. Button docs: bright blue rounded-pill button, soft-gray demo panels, clean sidebar. Feels current and approachable; slightly more generic than Astryx, and the Pro promo intrudes in docs.
- **Mantine — clean but the most conventional-looking of the top three.** Home: large black headline, bright Mantine-blue CTA, pale product screenshots. Button docs: classic docs layout, blue medium-radius button, dense demo controls/colour pickers. Competent and calm, but "default component library" rather than a distinctive modern brand.
- **Radix Themes — restrained, typographic, professional.** The docs are compact and text-led with periwinkle/indigo accents; the Button sample is small and neutral. Polished but quiet, not a strong "wow" direction.
- **Chakra UI — clean and spacious.** Home: teal accent, big headline with highlight, generous whitespace, live component cards (slider, pin input, tabs). Button docs: black button on white. Modern but more conventional; less identity than Astryx or HeroUI.
- **shadcn/ui (latest 2026 site) — very current.** Home: monochrome black/white, massive black display type, columns of mini-UI cards (forms, charts, QR) with black primary buttons and subtle radii. It looks more modern than the theme currently in Noname, which confirms the stale shadcn version/default theme is a large part of the "dated" impression.
- **Noname today (existing Dec 14 admin screenshot).** Gray sidebar, thin low-contrast borders, small text, plain blue links, large uniform white cards and lots of empty vertical space. It reads like an enterprise starter template from an earlier era. This is a typography/hierarchy/spacing/contrast gap, not just which component package is underneath.

Visual read: this pass supports the design-first order — **Astryx for the strongest distinct identity, HeroUI as the closest modern alternative, Mantine as the mature but visually safest/default option.** It also reinforces that upgrading the current shadcn theme (or replacing it with a strong theme) is necessary even after switching libraries.

Caveats: one screenshot per site (home + Button docs, light theme only); not a full audit of every component, dark mode, motion, or mobile. Marketing pages and docs-site chrome differ from real product screens; the Button pages are the fairer component comparison. Screenshots are from 2026-12-16 and the sites can change.

## If Astryx — how I would adopt it

Treat it as a product-shell + primitive migration, not a global find/replace and not a full-app rewrite.

### 0. Technical spike first (clean branch, no production change)

- Install in a throwaway branch/surface: `@astryxdesign/core`, `@stylexjs/stylex`, a theme package, CLI as dev dep. Pin exact versions; theme and core must match exactly.
- Add `Theme` around the root; render AppShell + Button + Card + TextInput + Table + Dialog in light and dark.
- Verify: Rspack CSS load order, Tailwind classes still win where intended, no Tailwind preflight/reset conflict, per-component imports, actual initial/vendor bundle delta, editor/admin lazy chunks unaffected.
- Record go/no-go against: visual quality, bundle budget, a11y (keyboard/focus), and API stability.

### 1. Foundation (small, isolated)

- Add cascade layer declaration **before** the existing `@import "tailwindcss"` (Astryx's own recipe for an existing Tailwind app):

```css
@layer reset, theme, base, astryx-base, astryx-theme, components, utilities;
@import "tailwindcss";
@import "@astryxdesign/core/reset.css";
@import "@astryxdesign/core/astryx.css";
@import "@astryxdesign/theme-neutral/theme.css";
/* existing @config / :root / @theme rules stay below */
```

- If Rspack hoists imports so the layer line lands too late, put the `@layer` line in a separate `layers.css` imported first from `main.tsx` (Astryx documents this exact bundler hoisting trap).
- **Do not import `@astryxdesign/core/tailwind-theme.css` in the existing app initially.** It remaps common Tailwind names (`text-primary`, `bg-surface`, `border-border`, `rounded-lg`, `shadow-md`) and would silently repaint all existing UI. Legacy classes keep the current `--primary` etc.; Astryx uses its own `--color-*` variables so the two can coexist.
- Add `Theme` provider at root; choose light/dark/system deliberately (today there is no dark mode).
- Avoid `stylex.create`/`xstyle` and swizzling in the first pass. Published components need no StyleX compiler; use `className`/Tailwind for layout overrides. Add a StyleX compiler only if we later author StyleX.

### 2. Re-skin through the 8 local primitives first

- Reimplement `packages/client/src/components/ui/{button,input,card,alert,badge,separator,table,...}` as thin Astryx-backed components with the **same exported names/API**. That reaches 79 import sites in admin/editor without a 79-file big-bang edit.
- Then migrate the visible shell: admin shell/nav, editor chrome, forms, tables, dialogs. This is where a new visual language pays off fastest.
- Keep per-surface lazy chunks intact.

### 3. Replace the renderer vocabulary — the real work

- Today `platform/registry.ts` and `editor/registry.ts` spread `shadcnComponents`; `@noname/catalog` imports `shadcnComponentDefinitions` for schemas. To leave shadcn, Noname must own all three pieces:
  1. node-safe Zod schemas for the renderer vocabulary in `@noname/catalog` (shadcn import removed), 
  2. Astryx-backed React implementations in the client, 
  3. the same vocabulary in platform + editor registries.
- **Recommended: keep existing type names and prop contracts first**, and implement mapping adapters (`Button` → Astryx Button, `Card` → Astryx Card, etc.). This preserves stored layouts, seeds, editor metadata and AI vocabulary. Examples of prop translation needed: shadcn `variant`/`size` values, children vs Astryx `label`, `asChild`, controlled props (`value`/`onValueChange` style).
- A parallel `AstryxButton`/`AstryxCard` vocabulary is lower risk per screen but leaves two systems in the editor palette and doubles schema/maintenance; use only if a component's contract cannot be mapped.
- Update `platform/registry.ts`, `editor/registry.ts`, `@noname/catalog` imports, `catalog-vocabulary.test.ts`, `catalog-renderer-parity.test.ts`, editor palette metadata and spec-driven-ui docs. Expect the 36-type list to shrink/rename only in a later, explicit migration.
- New capabilities worth adding beyond parity: AppShell/SideNav/TopNav are mostly shell-level and already Noname-owned components; do not expose design-system-only props to tenants. Add new catalog types only where the content model can use them (e.g. empty state, status banner).

### 4. Remove the old layer

- After parity is proven: remove `@json-render/shadcn`, remove unused `components/ui` wrappers, delete old CSS variables only when no consumer remains, update docs/skills/tests. Until then both systems coexist visually — acceptable during a branch migration, not as a permanent end state.

### Validation gates for the eventual implementation (not run today)

- `pnpm typecheck`; full tests around catalog parity/vocabulary/no-hardcoded-copy; build.
- Browser-verify every major surface in light + dark: home/storefront, login/signup/reset, admin home, at least one list + form + settings panel, editor shell/canvas/palette, extension catalog blocks.
- Keyboard/focus check for dialogs, menus, tabs, tables; reduced-motion check if any Motion-like animations are added.
- Compare initial/storefront bundle before/after; confirm admin/editor remain async and no whole-library root import leaks into storefront.
- Validate that existing saved layout JSON still renders after vocabulary swap.

### Rough effort (order of magnitude, not a commitment)

- Spike / proof: days, not weeks.
- Skin + admin/editor shell through 8 primitives: medium; hidden in 79 files' assumptions about class names and DOM structure.
- 36 renderer adapters + schema ownership + editor + tests + browser pass: the largest part. Expect real design decisions per component (variants, accessibility, uncontrolled inputs), not just import swaps.

## Recommendation

1. **Bake-off first, judged on visuals: Astryx vs HeroUI vs Mantine.** Build the same small page with each (AppShell, Button, TextInput, Select, Card, Table with sort/select, Dialog, Tabs, Badge, Alert) in light and dark. Make the visual decision first; treat Tailwind retention as a cost line, not a requirement. If visuals tie, HeroUI is the cheapest migration and Mantine the broadest mature library.
2. **Do not switch only on the library's marketing demos.** All three will still need a real Noname theme (typography, color, spacing, radii, elevation, dark mode). Accept Astryx's Beta risk and StyleX/theme lockstep only if its look is clearly why we choose it.
3. **Do not add several libraries at once.** One design system, one token source; migrate surface by surface through adapter layers. Chakra stays a fallback, Radix Themes a restrained polished option, daisyUI a pure-CSS theme refresh, Aceternity optional public-site decoration only.
4. **In parallel, fix the non-library causes of "dated":** give the current stack a real theme (colour, type scale, spacing, radii, elevation, dark mode), replace the inline-styled `*Base` blocks with token-based components, and give the default home a designed starter layout. Other libraries will not fix these by themselves.

## Open questions for the owner

- What is "modern" here: calmer dense product UI (HeroUI/Mantine/Astryx/Radix) or mostly a flashier public marketing site (Aceternity)?
- Is Beta software acceptable as the base of the whole admin/editor UI, or must it be >=1.0?
- Is a paid Pro tier acceptable for some app-level components (HeroUI Pro) or must every component we adopt be free/open source?
- Is the intended scope the whole client (platform renderer + admin + editor + extension blocks) or only the tenant-facing public pages?
- Any brand/design direction already decided (fonts, colour, radius, dark mode)? Without it, any library will reproduce the same generic look.

## Owner preference and follow-up check (2026-12-16, later)

The owner prefers **shadcn/ui latest** — the black-and-white, large-type site feels right — and is wary of HeroUI's paid Pro components and of libraries replacing Noname-owned behaviors such as commerce pagination. No code was changed in this pass.

Verified:

- **shadcn/ui is MIT and free.** The `shadcn-ui/ui` GitHub repo reports MIT and 130,780 stars; the official components are source you copy into the app. The official components have no Pro/paid gate. The project is **already on a shadcn-shaped stack**, but not the latest site look: `packages/client/package.json` uses `@json-render/shadcn` **0.20.0**, while npm's latest is **0.24.0**. The 8 local `components/ui` primitives are hand-rolled shadcn-style components. The current shadcn docs also offer Base UI / React Aria / Radix UI flavors.
- **HeroUI licensing is not a blocker, but there is an open-core split.** The open-source `@heroui/react` core is Apache-2.0 (free for commercial/open-source use); HeroUI **Pro** is a separate paid product. The free core covers buttons, inputs, forms, dates, overlays, navigation and a free Table (sorting/selection/resizing/virtualization). AppLayout, Command, DataGrid and Kanban are Pro. If the product rule is "all UI must be OSS with no paid tier", the free core is still legal to use, but we would lose those app-level extras and need our own equivalents. This is a product-fit constraint, not an open-source-license failure.
- **"Most libraries have their own Pagination" — true.** Docs pages for Pagination exist for Astryx, HeroUI, Mantine, Chakra and shadcn; Radix Themes' Pagination URL returned 404 (it has no Pagination page in its Themes docs). Those are generic page-number/previous-next controls.
- **Noname's Pagination is not a generic component and is not client-side list slicing.** It is a commerce-extension contract that deliberately overrides shadcn's generic `Pagination` (the pinned name collision in `catalog-vocabulary.test.ts`). `packages/catalog/src/commerce.ts:230-238` declares only `listingKey`, previous/next/page labels; `packages/extensions/src/commerce/storefront-components.tsx:485-537` renders previous/next controls that call the `loadPublishedContent` action with a cursor and `pageAction`; `packages/extensions/src/commerce/actions.ts:104-172` fetches the next page with the cursor, records the server's `nextCursor` and maintains `previousCursors`. State is in the browser; the data pagination is **cursor-based on the server**. A library's built-in Pagination can never replace this behavior — only supply visual styling for the buttons.

Conclusion for the owner's preference:

1. **Pick shadcn/ui as the direction.** It is MIT/free, matches the existing 36-type renderer vocabulary and local primitives, and has the cleanest path to a current look. Keep using shadcn's Button/Card/Input/etc. and keep Noname's `Pagination` as the domain-specific override.
2. **"shadcn/ui" is not a switch that by itself modernizes the app.** We still need to refresh the theme (old light-only `:root` palette), typography/spacing hierarchy, legacy inline `*Base` blocks and default layouts — and likely move `@json-render/shadcn` 0.20 → 0.24 with its migration. The latest shadcn site screenshot is evidence that this styling work is the main lever.
3. **HeroUI is now not the pick** given the preference for an uncomplicated free OSS stack. Astryx and Mantine remain fully MIT alternatives, but they are different design systems and would be a larger detour from the shadcn-shaped codebase.
