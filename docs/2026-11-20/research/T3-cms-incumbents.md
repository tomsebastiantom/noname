# Track T3 — CMS, DXP and web-platform incumbents — the enterprise and agency channel

**Status:** first pass. No prior version of this file existed.
**Date:** 2026-11-20
**Scope:** WordPress (+VIP), Webflow, Wix/Squarespace, Drupal, and headless — Sanity, Contentful, Storyblok,
Builder.io, Prismic, Hygraph, Payload, Directus, Strapi. MACH Alliance / composable DXP claims.
**Method note:** 20 page reads. The web-search engine was rate-limited after the first wave, so most vendor
pages were fetched directly and read as raw text; no aggregator is used for pricing. Prices are list prices
seen on 2026-11-20 and are *not* discounted, negotiated, or converted to a single currency.

---

## 60-second summary

- **No incumbent sells the thing we have.** Across 13 platforms, the four capabilities — (1) a non-technical
  admin creates a **new page type**, (2) that same admin composes a **new app screen**, (3) with **permissions**,
  (4) with **rollback** — never appear together. Each vendor owns two of the four at most.
- **Governance is the paywall, not the product.** Approvals, releases, rollback, custom roles, SSO and audit
  logs are consistently *Enterprise-only*: Webflow gates publishing workflows at **$2,500/mo (≈$30k/yr)**;
  Sanity, Contentful, Storyblok, Hygraph and Prismic gate the same primitives behind "contact sales". The
  mid-market cannot buy safe composition at a self-serve price.
- **Headless CMS is a content API, not a UI layer.** Eight of the nine headless vendors ship JSON/GraphQL and
  stop; Builder.io is the exception, and Contentful's Studio composes pages (not app screens). None of them can
  render or govern an *app screen* — the buyer still owns the front end and the deploy.
- **AI page generation is table stakes, and metered.** Every vendor now sells AI as credits/tokens on top of
  seats (Storyblok 25k–500k credits, Sanity 1,000–5,000 credits, Webflow 200–400 credits + $20/2,000, Builder
  $25/500, Hygraph 100k–2M tokens). Differentiating on "AI writes your page" is not available.
- **MCP is the 2026 battleground.** Webflow, Strapi (GA), Prismic, Hygraph, Builder and Directus all ship MCP
  servers so agents can drive the CMS. Agent access to content is normalising *without* a matching governance
  model — a gap that is squarely ours.
- **WordPress is still the default and is shrinking slowly.** 57.4% of known-CMS sites / 38.5% of all sites
  (W3Techs, 21 Nov 2026), with WordPress 7.0 on 70.4% of WordPress sites and Elementor on 31.5% — i.e. a third
  of WordPress sites already compose through a third-party plugin rather than core.
- **The channel is agency-shaped and price-sensitive.** Webflow agencies list "starting at" **$999–$150,000**
  per project in Webflow's own directory; agency workspaces cost **$16–$35/mo**. Agencies buy cheap seats and
  sell expensive projects — they are the natural reseller for a per-tenant release layer.
- **The one real strategic opening:** be the *release control plane for composed surfaces* (page types + app
  screens in one permissioned, rollback-able release), sold per tenant to agencies and platform teams — not
  another CMS, and not another page generator.

---

## Findings

### 1. Market position — who actually has share

| claim | source URL | source date | confidence |
|---|---|---|---|
| WordPress is used by 57.4% of websites with a known CMS, equal to 38.5% of all websites | https://w3techs.com/technologies/details/cm-wordpress | 2026-11-21 | high |
| WordPress 7 is used by 70.4% of WordPress sites; version 6 by 23.1% | https://w3techs.com/technologies/details/cm-wordpress | 2026-11-21 | high |
| Elementor is used by 31.5% of WordPress sites; WooCommerce by 19.7% | https://w3techs.com/technologies/details/cm-wordpress | 2026-11-21 | high |
| Aggregator reading of the same panel: WordPress 41.2% of all sites / 59.1% of CMS, July 2026, down from a 43.6% January 2025 peak; "None detected" rose 28.6%→30.4% | https://resources.review42.com/wordpress-statistics/ | 2026 (cites W3Techs 2026-07-20) | med — secondary aggregator, arithmetic shown |
| Same aggregator: Shopify 5.3%, Wix 4.3%, Squarespace 2.5%, Joomla 1.2%, Webflow 0.8%, Drupal 0.7% of all sites | https://resources.review42.com/wordpress-statistics/ | 2026 (cites W3Techs 2026-07-20) | low — secondary only, not re-verified against W3Techs for each vendor |
| Drupal claims 400k+ sites, 70% of the top 100 universities, 100+ Drupal Certified Partners, 150+ countries | https://new.drupal.org/drupal-cms | undated; retrieved 2026-11-20 | med — vendor marketing claim |

**Read:** WordPress's absolute base is enormous and eroding at the margin, and the erosion is not to a rival CMS
— it is to "no detectable CMS", i.e. generated/static output. That is the same pressure our category faces, and
it means a strategy premised on displacing WordPress is a share fight we lose; a strategy premised on governing
output that *replaces* WordPress pages is aligned with where the traffic is actually going.

### 2. Question (a) — can a non-technical admin compose NEW page types and app screens, safely?

The honest answer is **not one of them, in one product**. The capabilities are split across two families, and
each family has exactly one half.

| claim | source URL | source date | confidence |
|---|---|---|---|
| Webflow publishes "publishing workflows", "single-page publishing", "site activity log & API", "foundational governance" only from the **Team** platform plan at **$2,500/mo, annual contract required** | https://webflow.com/pricing | 2026-11-20 | high |
| Webflow puts "granular permissions", "custom roles", "advanced governance" behind **Enterprise (custom quote)**; EU hosting is Enterprise-only | https://webflow.com/pricing | 2026-11-20 | high |
| Webflow site-level roles and publishing permissions start one tier lower, on the **Growth workspace at $49/mo** — i.e. role granularity exists, approval does not | https://webflow.com/pricing | 2026-11-20 | high |
| Sanity sells "Content releases" + "Rollback releases" + "Full audit trail & History API" on **Enterprise only**; Growth ($15/seat/mo) stops at comments, tasks, scheduled drafts, 90-day review history | https://www.sanity.io/pricing | 2026-11-20 | high |
| Contentful offers a **Visual modeler**, content types, environments (2 free / 4 Lite / custom), environment aliases and custom roles — with custom roles, SSO, SCIM, env governance and EU residency on **Enterprise** | https://www.contentful.com/pricing/ | page carries a 2025-11-26 build stamp; retrieved 2026-11-20 | med — page appears stale (see AI table) |
| Contentful **Studio** is a drag-and-drop canvas with "full control over which elements of your design components can be changed", sold as a custom annual plan, requiring an Experiences SDK to register components | https://www.contentful.com/pricing/ | 2026-11-20 | high |
| Storyblok sells **components** (its block/schema unit) as a plan quota — 200 free / 600 Growth / unlimited at Premium — with a Visual Editor on every plan and content-versioning retention of 1 day free, 30 days Growth, 180 days Premium, unlimited Elite | https://www.storyblok.com/pricing | 2026-11-20 | high |
| Storyblok gates Environments, Release Management, Custom Roles & Workflows, SSO/SCIM, A/B testing and AI SEO behind **Premium/Elite (custom)** | https://www.storyblok.com/pricing | 2026-11-20 | high |
| Prismic gives **unlimited types, unlimited slices, Visual Page Builder, Releases and "Full revision history" on the free plan**, and custom roles/SSO/backups only on Enterprise (custom) | https://prismic.io/pricing | 2026-11-20 | high |
| Prismic's user *roles* only begin on Medium at **$150/mo per repository**; a development environment is **$3,000/yr** | https://prismic.io/pricing | 2026-11-20 | high |
| Hygraph sells models as a quota (20 Hobby / 40 Growth / 500 Enterprise) and components (10/20/150), with custom roles, audit logs (90-day), SSO, multitenancy and IT security review on **Enterprise**; version retention 14 days Growth → 365 days Enterprise | https://hygraph.com/pricing | 2026-11-20 | high |
| Directus sells collections as a quota (25 Core / 50 Team / 200+ Enterprise) with "Advanced RBAC" on Core ($89/mo), SSO on Team ($588/mo billed yearly), and "Revisions History" retained 30 days on Core, 90 days on Team | https://directus.io/pricing | 2026-11-20 | high |
| Directus Team pricing is internally inconsistent on its own page: $588/mo billed yearly in the plan card vs "$499/mo with an annual commitment ($5,988/year) or $599/mo rolling monthly" in the FAQ ($698/mo also appears) | https://directus.io/pricing | 2026-11-20 | high that the page conflicts; price itself low |
| Strapi prices environments explicitly: 1 included on Starter/Pro, 2 on Business, **+$60/env/mo on Pro and +$300/env/mo on Business**, backup retention 1 month, 99.9% SLA only on Business ($450/mo) | https://strapi.io/pricing | 2026-11-20 | high |
| Builder.io sells "Code" (visual IDE / design-to-code) and "Content" (visual CMS) separately, with Admin/Developer/Designer/Editor roles from Team ($40/user/mo) and custom RBAC, SSO, privacy mode on Enterprise | https://www.builder.io/pricing | 2026-11-20 | high |
| Payload states its model plainly: "Define your schema in code, and get a full backend"; enterprise feature list is SSO, AI auto-embedding, publishing workflows, visual editor, static A/B testing | https://payloadcms.com/ | retrieved 2026-11-20 | high |
| Drupal CMS 2.0 ships "Visual page building with Drupal Canvas", "site templates install in under 3 minutes", "ready-to-use content types", "optional AI tools with governance", and claims 26–33% faster performance | https://new.drupal.org/drupal-cms | retrieved 2026-11-20 | med — vendor claims, version 2.0 |
| WordPress VIP sells three tiers (Standard/Enhanced/Signature) of *managed hosting + workflow + governance*, not a composition model: 10/100/1,000 network sites, 99.95/99.99% uptime, 60/30/15-minute urgent response | https://wpvip.com/pricing/ | retrieved 2026-11-20 | high |
| Squarespace sells pages and sections, not data models: 4 website plans, contributors 2→unlimited, Fluid Engine drag-and-drop, no content-type or permission model exposed | https://www.squarespace.com/pricing | retrieved 2026-11-20 (prices displayed in CAD by geo) | high |

**Synthesis — the four-cell test**

| Platform family | New page type by non-technical admin | New app screen by same admin | Fine-grained permissions | Release/rollback | Verdict |
|---|---|---|---|---|---|
| Webflow | ✗ (CMS collections are Designer work) | ✗ (Cloud *hosts* apps; does not compose them) | partial ($49 roles / $2,500 approvals) | partial ($2,500/mo) | page composition + governance, no data model, no apps |
| WordPress + VIP | partial (plugins/CPT UI; not safe by default) | ✗ | partial (roles core, caps via plugins) | partial (post revisions, not release-level) | huge install base, no safety model |
| Drupal CMS 2.0 | ✓ (content types + fields in admin UI) | ✗ | ✓ (granular permission system) | ✓ (node revisions, revert) | **closest on 3 of 4**, weakest UX/buyer |
| Squarespace / Wix | ✗ | ✗ | ✗ | ✗ | AI pages only |
| Contentful | ✓ (visual modeler) | ✗ (Studio composes pages, not app screens) | ✓ Enterprise | ✓ Enterprise (env alias) | strongest enterprise content governance |
| Sanity | ✗ (schema in Studio code) | ✗ | ✓ Enterprise | ✓ Enterprise (releases + rollback) | developer-first, enterprise governance |
| Storyblok | ✓ (UI components) | ✗ | ✓ Premium | ✓ Premium | best mid-market visual composition |
| Hygraph | ✓ (models in UI) | ✗ | ✓ Enterprise | partial (version retention) | schema-first, federation |
| Prismic | ✓ (types on free plan) | ✗ | partial (roles from $150) | ✓ (releases + revision history, free) | cheapest safe composition, no app layer |
| Directus | ✓ (collections in Studio) | ✗ | ✓ (RBAC on $89) | partial (revisions 30/90 days) | closest on data model + RBAC |
| Strapi | ✓ (content-type builder) | ✗ | ✗ self-serve (Enterprise) | partial (backups, envs paid) | dev-first, cheap entry |
| Payload | ✗ (schema in code) | ✗ | ✓ (code-defined access control) | ✗ (git) | framework, not a platform |
| Builder.io | partial (models in UI) | ✓ (Code generates apps from your design system) | ✓ Team/Enterprise | partial (git + previews) | **closest on app screens** |

*Cells marked ✓/partial are product-behaviour judgements derived from the plan matrices and feature lists cited
above; vendor pricing pages rarely document schema authoring directly. Treat ✓ as high confidence where the
vendor sells the primitive as a quota ("collections", "models", "components", "types"), and as med where it is
inferred from positioning. See Open questions.*

**The answer to (a), stated precisely:** the *primitives* exist and are individually boring. What does not exist
is a single release object that contains **a new page type and a new app screen together**, applied under a
role that cannot see data it should not, with a one-click return to the previous state. Drupal gets types +
permissions + revisions but no apps and a hostile UX. Builder.io gets apps + roles but treats the schema as code
in a repo. Directus gets model + RBAC but has no rendering layer at all. Everybody else is a content API.

### 3. Question (b) — what agencies charge, and what is missing for them

| claim | source URL | source date | confidence |
|---|---|---|---|
| Webflow's public partner directory lists agency "starting at" prices spanning **$999, $2,500, $3,500, $4,000, $5,000, $10,000, $15,000, $30,000, $50,000, $75,000 and $150,000 USD** across the first page of results | https://webflow.com/certified-partners/browse | retrieved 2026-11-20 | med — figures read from directory cards via search extract, individual cards not re-opened |
| Webflow prices agency supply deliberately cheap: **Agency workspace $35/mo, Freelancer $16/mo**, with 3 free client seats per site on Agency and "1 free client seat per paid site" on Starter | https://webflow.com/pricing | 2026-11-20 | high |
| Webflow's partner programme has two tiers (Certified, Premium) granting commission, directory listing, client-matching and beta access; entry is by delivering client projects | https://webflow.com/certified-partners/apply | retrieved 2026-11-20 | high |
| Prismic states that "some headless CMS platforms have restructured pricing and raised their floors this year" and positions its own unchanged plans against that | https://prismic.io/pricing | 2026-11-20 | high — competitor-acknowledged 2026 price inflation |
| Drupal maintains a certified-partner network of 100+ agencies and a "Find a Migration Partner" channel | https://new.drupal.org/drupal-cms | retrieved 2026-11-20 | med |
| Directus runs an Agency Program (referrals, discounts, co-marketing); Strapi runs an agency/tech/services partner programme; Squarespace runs "Circle" for freelancers and agencies; Storyblok runs a solution-partner programme | https://directus.io/pricing ; https://strapi.io/pricing ; https://www.squarespace.com/pricing | retrieved 2026-11-20 | high that the programmes exist |
| Drupal's own case study framing targets WordPress refugees: "From WordPress Worries to Drupal CMS Confidence", claiming an 88% performance improvement and a 6-week migration for a small non-technical team | https://new.drupal.org/drupal-cms | retrieved 2026-11-20 | low — vendor case study, unaudited |

**What agencies are structurally missing (inference, clearly labelled):** an approval-and-rollback layer they can
give a *client's* marketing team without buying an enterprise tier. The evidence is the gating pattern, not a
survey: publishing workflows are $2,500/mo at Webflow, releases/rollback are Enterprise at Sanity, environments
and release management are Premium at Storyblok, custom roles are Enterprise at Prismic and Hygraph, SSO is
Team ($588/mo) at Directus. An agency running 20 client sites at $35/mo cannot put any of that in front of a
client. They either hand-roll it (git + staging) or sell "we'll make the change for you" — which is exactly the
ticket-based dependency that Webflow and VIP both market against ("publish without filing an engineering ticket").

*No agency survey, rate card or interview was obtained in this pass. Do not quote an agency's words from this
document.*

### 4. Question (c) — how enterprises buy

| claim | source URL | source date | confidence |
|---|---|---|---|
| Webflow Enterprise explicitly offers "security audits and questionnaires", "MSAs and SLAs", "custom billing and invoicing", custom hosting clusters for traffic, and EU hosting | https://webflow.com/pricing | 2026-11-20 | high |
| Webflow Enterprise adds SSO/SCIM-adjacent controls via "custom roles", "granular permissions", "secure integrations", dedicated account manager, enhanced SLAs | https://webflow.com/pricing | 2026-11-20 | high |
| Contentful Enterprise lists ISO 27001, SOC 2 Type 2, EU data residency, SCIM via IdP, environment governance, custom roles/tag-based permissions, "Infosec and legal review", 99.99% uptime SLA, bank transfer/invoicing | https://www.contentful.com/pricing/ | 2026-11-20 | high |
| Sanity includes SOC 2, GDPR, CCPA and PCI DSS on **all** plans, and adds SSO/SAML, custom access control, audit log, uptime SLA, invoicing and org-level billing on Enterprise | https://www.sanity.io/pricing | 2026-11-20 | high |
| Hygraph Enterprise adds "IT Security Review", audit logs (90-day retention), penetration testing as an add-on, 9 shared / 34 dedicated regions, custom T&Cs, 99.95% SLA, SSO, multitenancy | https://hygraph.com/pricing | 2026-11-20 | high |
| Storyblok Premium/Elite add SSO, SCIM, "Security Audit", preferred data centres, 99.9%/99.99% SLA, wire transfer and managed backups (7 years on Elite) | https://www.storyblok.com/pricing | 2026-11-20 | high |
| Strapi states SOC 2 and GDPR compliance on its Cloud pricing page (no tier restriction shown) | https://strapi.io/pricing | 2026-11-20 | med — badge claim, no report link on page |
| Directus displays SOC 2 Type II and GDPR compliance badges and states self-hosting is available on every tier | https://directus.io/pricing | 2026-11-20 | med — badge claim |
| WordPress VIP sells by SLA tier and annual contract: 60/30/15-minute urgent response, 99.95–99.99% uptime, 10/100/1,000 network sites, 10/300/300 concurrent editors, no overage charges, "a number you can take to finance" | https://wpvip.com/pricing/ | retrieved 2026-11-20 | high |
| WordPress VIP cites a Forrester Wave: Content Management Systems 2025 placement and a Forrester TEI claim of up to 45% lower development/maintenance cost | https://wpvip.com/pricing/ | retrieved 2026-11-20 | low — vendor-cited analyst material, not read |
| Builder.io Enterprise adds RBAC, SSO, privacy mode, training opt-out by default, uptime and premium support SLAs, Azure DevOps / Bitbucket Enterprise / GitLab Enterprise connectivity | https://www.builder.io/pricing | 2026-11-20 | high |

**What the buying path looks like, assembled from the artefacts vendors publish:** annual contract → security
questionnaire + DPA + SOC 2 / ISO 27001 evidence → data-residency selection (EU, and at Hygraph up to 34
regions) → SSO/SCIM integration → custom roles and audit-log retention → SLA tier. RFP-driven selection is
visible only indirectly (analyst placements such as Forrester Wave are quoted as sales collateral); **no vendor
publishes an RFP template, and no RFP document was read in this pass** — treat "enterprises run RFPs" as
industry assumption, not a sourced claim.

### 5. What AI each shipped (as listed on their own properties, 2026-11-20)

| Vendor | AI surface sold | Metering | Source | Confidence |
|---|---|---|---|---|
| Webflow | "Webflow AI", **AEO agents**, AI credits, "MCP server" on every site plan, AI-powered translation in Localize, "AI Optimize" | 200/300/400 credits by plan; $20/mo per 2,000 | https://webflow.com/pricing | high |
| Sanity | AI Assist, **Content Agent** (incl. Slack/API), Agent Actions, semantic search, embeddings, "Sanity Context" knowledge bases, AI credits | 1,000 free/Growth, 5,000 Enterprise; $0.05/credit | https://www.sanity.io/pricing | high |
| Contentful | **AI Actions** (translation, rewrite, alt text, SEO meta, product descriptions, tone), AI Experience/Audience Suggestions, AI Variant Generation, 20+ templates, BYO LLM by arrangement | Enterprise credits + pay-as-you-go | https://www.contentful.com/pricing/ | med — page still lists **Claude Sonnet 3.5 / GPT-4o / GPT-4o mini**, i.e. 2024-era models, so the page is likely stale |
| Storyblok | AI Suite: AI translations (all plans incl. free), AI alt text, AI content generation, AI SEO, **Strata** semantic search, AI Search, "Storyblok Agents" | 25k free → 100k Growth → 200k Growth Plus → custom; $20/200k | https://www.storyblok.com/pricing | high |
| Hygraph | AI Assist, AI tokens, "Agentic CMS" positioning, Claude + Hygraph MCP workflows webinar | 100k / 300k / 2M+ tokens | https://hygraph.com/pricing | high |
| Prismic | **Prismic MCP in the Claude and ChatGPT plugin stores**; "AI features beta — upon request" on every plan | not metered | https://prismic.io/pricing | high |
| Builder.io | Agent credits, **Agent-Native** positioning, Builder Agent in Slack and JIRA, built-in and custom MCP servers, Quality Review Agent, "Agent-Native Hackathon" | 60/mo free, 500/mo paid, $25 per 500 | https://www.builder.io/pricing | high |
| Directus | AI Assistant (OpenAI, Anthropic, Gemini), AI Translations, custom LLM on Enterprise, "AI & MCP" product page | included in tiers | https://directus.io/pricing | high |
| Strapi | **Strapi MCP now GA** ("let your agents manage your Strapi content"), Strapi AI product | not shown on pricing page | https://strapi.io/pricing | high for the MCP claim |
| Payload | "AI-ready": automatic RAG/vector embedding, AI auto-embedding in enterprise features, "Agentic Content Framework" | not shown (no public price page found) | https://payloadcms.com/ | high for claims |
| Squarespace | AI Website Builder, **Design Intelligence**, built-in AI tools, "AI Visibility" (brand tracking in AI search), AI credits | 10 one-time / 20 / 40 / 120 per month | https://www.squarespace.com/pricing | high |
| Drupal CMS | "Optional AI tools with governance", "AI-powered building"; separate "Drupal AI" product line | not metered | https://new.drupal.org/drupal-cms | med |
| WordPress VIP | AI positioned as editorial/analytics value (Parse.ly, "content intelligence"), not page generation | n/a | https://wpvip.com/pricing/ | med |

**Conclusion: AI page generation is table stakes, not differentiation.** Seven of the thirteen vendors meter AI
as credits or tokens (Webflow, Sanity, Contentful, Storyblok, Hygraph, Builder, Squarespace); two expose it on
free tiers (Storyblok's 25k credits and free translations, Prismic's MCP in the Claude/ChatGPT stores); Drupal
and WordPress VIP barely market generation at all. Note the inversion that matters for us: AI *generation* is
cheap and abundant, while AI *authority* (what an agent may change, under whose role, revertible to which
release) is sold at enterprise prices — or not sold at all.

### 6. MACH Alliance and composable DXP claims

| claim | source URL | source date | confidence |
|---|---|---|---|
| MACH Alliance describes itself as "the global industry body for open, composable, and connected enterprise technology – the foundation and the framework for the agentic era" | https://machalliance.org/ | retrieved 2026-11-20 | high |
| MACH now runs two pillars: "MACH Foundations" and an **Agent Ecosystem** with a 2026 charter, an Agent Solutions Hub (agent solutions "live in production"), and an "Agent Ready Award" | https://machalliance.org/ | retrieved 2026-11-20 | high |
| MACH asserts "Organizations with fully composable architecture are 6X more likely to achieve clear AI ROI" | https://machalliance.org/ | retrieved 2026-11-20 | low — unlinked vendor statistic |
| MACH claims a practitioner community of "over 250,000" and a member directory paginated to 7 pages (member count not stated on the homepage) | https://machalliance.org/ | retrieved 2026-11-20 | low — self-reported, count unverifiable from the page |
| A 2025 recap claims the Alliance was "backed by its largest member cohort to date of over 100 organizations" | https://machalliance.org/insights-hub/mach-alliance-caps-transformative-2025 | 2025 (undated on page as read; search extract) | med — primary domain, not re-read in full |
| Certification is sold as buyer-facing proof: "MACH certification tells buyers what your architecture actually stands for… and puts you in front of the organizations actively looking for solutions that meet that bar" | https://machalliance.org/ | retrieved 2026-11-20 | high |
| A practitioner critique argues the label has drifted from architecture to commerce and that "composable commerce" is where results actually landed | https://www.64labs.com/articles/what-happened-to-the-mach-alliance | 2025 (undated on page as read) | low — secondary commentary |
| Vendors in this track that market MACH membership or MACH language on their properties: Storyblok (MACH Alliance link in footer), Contentful (MACH explainer content), Hygraph ("composable"), Builder.io ("Composable DXP Guide") | https://www.storyblok.com/pricing ; https://www.contentful.com/pricing/ ; https://www.builder.io/pricing | retrieved 2026-11-20 | med |

**Read on MACH:** "composable" has completed its journey from architecture claim to procurement checkbox, and the
Alliance has re-anchored itself on agents rather than on decoupling. That is a tell: the buyer's question in 2026
is no longer "is it composable?" but "can I let an agent touch it?" — and the Alliance currently certifies
*architecture*, not *authority*. Nobody in the MACH orbit certifies "an agent may change this surface, as this
role, and we can prove and undo it". That is an unclaimed standards seat, and a plausible reason for a vendor to
talk to us.

---

## Player / project table

| name | what it is | buyer | price entry point | strength | limit | source |
|---|---|---|---|---|---|---|
| WordPress (+VIP) | open-source CMS; VIP is Automattic's managed enterprise tier | SMB/agency (core); enterprise & government (VIP) | core free; VIP: "request pricing", annual contract | 38.5% of all sites; enormous plugin/agency supply; VIP gives real SLAs | no safety model by default; CPTs and layout need plugins/code; VIP price opaque | https://w3techs.com/technologies/details/cm-wordpress ; https://wpvip.com/pricing/ |
| Webflow | visual site builder + hosting + now app hosting and MCP | marketing teams; agencies; enterprise | $15/mo Basic, $25/mo Premium (CMS); Team $2,500/mo; Enterprise custom | best design-to-publish UX; real governance (approvals, single-page publish) once you pay | governance at $30k/yr; no data model, no app composition; CMS limits | https://webflow.com/pricing |
| Squarespace | all-in-one website/ecommerce for SMB | solo operators, small business | CA$30–139/mo (≈50% annual promo) | cheapest credible AI site generation; commerce bundled | no data models, no permissions model, no governance | https://www.squarespace.com/pricing |
| Wix | all-in-one website builder (+ Wix Studio for agencies) | SMB; agencies via Studio | **not verified this pass** | scale, agency tooling | **unverified** | — (fetch failed; see Unverified) |
| Drupal CMS 2.0 | open-source CMS with a marketer-facing distribution ("Canvas" visual builder) | government, higher-ed, enterprise | free (hosting/agency extra) | content types + granular permissions + revisions out of the box; 100+ certified partners | UX and talent cost; no app screens; 2.0 is young | https://new.drupal.org/drupal-cms |
| Contentful | enterprise headless CMS + Studio + Personalization + AI Actions | enterprise marketing/platform teams | Lite $300/mo; Enterprise custom | strongest governance story: environments, aliases, ISO/SOC2, EU residency, Studio | Studio is page composition, not app screens; AI Actions enterprise-only; AI page content looks stale | https://www.contentful.com/pricing/ |
| Sanity | headless content platform with React Studio | product/dev teams; enterprise | $15/seat/mo Growth; Enterprise custom | real-time content lake, releases + rollback (enterprise), Content Agent | schema is code; governance (releases, audit, SSO) enterprise-only | https://www.sanity.io/pricing |
| Storyblok | visual-editor-first headless CMS | mid-market marketing teams; agencies | $99/mo Growth; $349 Growth Plus; Premium/Elite custom | best "editor sees the page" experience; UI components; releases at Premium | environments/releases/roles all gated to custom pricing; no app layer | https://www.storyblok.com/pricing |
| Builder.io | visual CMS ("Content") + design-to-code IDE ("Code") with agents | product/design/dev teams; enterprise | $24/user/mo Pro; $40 Team; Enterprise custom | closest thing to non-technical *app screen* generation from a design system; MCP + agents | app output is code in your repo; not a content system of record; per-seat cost | https://www.builder.io/pricing |
| Prismic | headless CMS built around Slices + Visual Page Builder | small teams; agencies | free; $10 / $25 / $150 / $675 per repo/mo | unlimited types/slices, releases and revision history even on free | roles start at $150; AI is "beta upon request"; no app layer | https://prismic.io/pricing |
| Hygraph | GraphQL-native headless CMS with federation | enterprise multi-brand | $199/mo Growth; Enterprise custom | content federation, multitenancy, 34-region dedicated option | models capped (40 Growth / 500 Ent); custom roles/audit enterprise-only | https://hygraph.com/pricing |
| Payload | open-source Next.js CMS/app framework | developers, agencies, enterprise | **no public price found** (pricing URL 404 on 2026-11-20); enterprise demo | full ownership, code-defined access control, multi-tenancy, white-label | schema in code — explicitly not an admin-composable model; no public pricing | https://payloadcms.com/ |
| Directus | "collaborative backend" — database-first data platform with Studio | agencies, product teams | $89/mo Core; Team ~$499–$698/mo; Enterprise custom; free OIG tier | collections + RBAC + revisions at the lowest price point of any vendor here | no rendering layer; revisions time-limited; Team price inconsistent | https://directus.io/pricing |
| Strapi | open-source headless CMS (Node) | developers; agencies | $35 / $90 / $450 per project/mo (Cloud) | cheapest production headless entry; MCP GA; self-host free | RBAC/SSO enterprise; environments cost +$60–300/mo; SOC2 badge only | https://strapi.io/pricing |
| MACH Alliance | vendor-neutral industry body for composable architecture, now agents | enterprise architects; vendors seeking proof | membership (price not published) | defines the vocabulary buyers use; agent ecosystem in 2026 | certifies architecture, not authority/governance; unlinked ROI claims | https://machalliance.org/ |

---

## Unverified / assumption

- **Wix pricing, plans and AI features** — `wix.com/plans-pricing` returned 404 and `wix.com/plans` exceeded the
  fetch size limit. No Wix number in this document is sourced. Do not use Wix in any comparison until re-read.
- **Payload's acquisition history and current pricing.** A Figma–Payload relationship is widely referenced but
  **was not verified**: search was unavailable and `payloadcms.com/pricing` returned 404. Only the homepage
  claims above are sourced. Treat "Payload is free/open source, enterprise by quote" as an inference.
- **Sanity's schema authoring model** (code vs UI) is inferred from its positioning and plan matrix, not read
  from docs. Same caveat for Strapi's content-type builder and Hygraph's model editor.
- **Agency sentiment.** No survey, rate card, forum thread or interview was collected. The "what agencies say is
  missing" section is my structural inference from tier gating, and is labelled as such.
- **RFP behaviour.** No RFP or security questionnaire was read. Procurement sequences are inferred from
  published artefacts (MSA/SLA, SOC 2, DPA, residency, SSO/SCIM).
- **MACH member count**, **WordPress VIP list pricing**, **Acquia/Drupal enterprise pricing**, **Wix Studio
  pricing**: all unpriced or unread in this pass.
- **Webflow CMS item/collection quotas** per tier (secondary sources disagree with the pricing page) — omitted
  rather than guessed.

---

## So what for market entry

- **Do not enter as a CMS, a page builder, or an AI generator.** Those three are saturated at every price point
  from $0 (Prismic free, Drupal, Strapi self-host) to $2,500/mo (Webflow Team), and AI generation is metered
  everywhere. Any positioning that starts with "AI builds your page" is competing with free.
- **The unclaimed cell is the release object, not the editor.** Sell "one permissioned release containing a new
  page type *and* a new app screen, revertible in one action, with the audit trail a client's auditor will
  accept". No vendor in this track ships that: Drupal has the safety primitives without apps, Builder.io has
  apps without the content model, Contentful has the governance without app screens, and every one of them
  charges enterprise money for the safety half.
- **Price against the governance paywall, not against the CMS.** Webflow charges **≈$30k/yr** for publishing
  workflows and single-page publishing; Sanity, Contentful, Storyblok, Hygraph and Prismic all put
  releases/rollback/custom roles/SSO behind a quote. A per-tenant release layer priced in the **$300–$1,000/mo**
  band undercuts that by roughly 3–10x while still being an upsell for an agency that currently has
  nothing. (Price hypothesis, not evidence.)
- **Sell through the agency channel, because the agency is the one who feels the gap.** Agencies already pay
  $16–$35/mo for a workspace and sell $999–$150,000 projects; they cannot hand a client approvals at that
  margin. Multi-tenant, white-label, per-client isolation is a differentiator with exactly one incumbent
  analogue (Hygraph multitenancy, Enterprise). Our per-org model is the product, not the plumbing.
- **"AI page generation is table stakes" kills two ideas outright:** (i) an AI site builder for SMBs (Squarespace
  and Wix give it away with the hosting), and (ii) a headless CMS with AI writing features (all nine ship it,
  several on free tiers). Both would be features, not entries.
- **MCP is a distribution opportunity with a governance hole.** Six vendors confirmed shipping agent access to
  content in this pass and none of them shipped a way to say "this agent may propose, not publish, and here is
  the rollback". Being the authority layer that agents must pass through is a more defensible position than
  being another agent.

---

## Open questions

1. **Does any incumbent already do the full four-cell test in a product I did not read?** Highest-probability
   candidates to check next: Contentful Studio + environment aliases used together as an approval workflow;
   Builder.io "Code" with a non-developer Designer role actually shipping to production; Drupal Canvas 2.0's
   permission model for page-building components.
2. **What does Webflow's $2,500/mo Team plan actually include per site vs per workspace?** The page says site
   plans are "per site" but Team bundles site + workspace + seats; the real cost for a 20-site agency is unclear
   and materially changes the undercutting argument.
3. **What do mid-market agencies actually charge for a governed build** (approval workflow, staging, roles) as a
   line item, and would they resell it? Needs 5–8 interviews, not more desk research.
4. **Is SOC 2 Type II table stakes for our first ten customers, or only for the ones above 500 seats?** Every
   enterprise tier in this track advertises it; Strapi and Directus advertise it even on self-serve. If it is a
   gate at $500/mo, the roadmap changes.
5. **Payload/Figma:** confirm the ownership situation and whether pricing went enterprise-only, because a free
   code-first framework with a big agency base is either a competitor or a distribution channel.
6. **Wix, Acquia and WordPress VIP actual numbers** — three gaps in this pass; Wix matters for the SMB end,
   Acquia/VIP for the enterprise end of the two largest installed bases.
7. **Does the MACH Alliance have a governance/authority working group** we could join or pre-empt? The 2026
   charter is agent-focused; if "agent authority" is not chartered yet, that is a standards-shaped opening.

---

## Source list

All retrieved 2026-11-20 unless a page date is shown.

1. https://w3techs.com/technologies/details/cm-wordpress — WordPress usage/share, version and subtechnology split (page dated 21 Nov 2026).
2. https://resources.review42.com/wordpress-statistics/ — secondary aggregator of the same W3Techs panel, CMS comparison table and 2026 trend.
3. https://webflow.com/pricing — site/workspace/platform plans, add-ons, AI credits, enterprise procurement features.
4. https://webflow.com/certified-partners/apply — partner tiers, benefits, certification path.
5. https://webflow.com/certified-partners/browse — agency directory with "starting at" price anchors.
6. https://www.sanity.io/pricing — plans, roles, releases/rollback, audit, AI credits, add-ons, SOC 2 scope.
7. https://www.contentful.com/pricing/ — Free/Lite/Enterprise entitlements, AI Actions, Studio, Personalization, compliance matrix.
8. https://www.storyblok.com/pricing — plan and component/AI-credit matrix, versioning retention, Premium/Elite gating.
9. https://www.builder.io/pricing — Code vs Content, seats, roles, credits, MCP, enterprise controls.
10. https://directus.io/pricing — Core/Team/Enterprise, collections, RBAC, revisions, agency programme, SOC 2.
11. https://strapi.io/pricing — Cloud Starter/Pro/Business, environments pricing, backups, SLA, MCP GA banner.
12. https://hygraph.com/pricing — Hobby/Growth/Enterprise, models/components/locales, AI tokens, regions, audit.
13. https://prismic.io/pricing — repository-based plans, types/slices/releases, roles, SSO, dev environment pricing.
14. https://payloadcms.com/ — code-first positioning, enterprise feature list, multi-tenancy, agentic framing.
15. https://www.drupal.org / https://new.drupal.org/drupal-cms — Drupal CMS 2.0, Canvas, AI governance, partner network, site counts.
16. https://wpvip.com/pricing/ — Standard/Enhanced/Signature tiers, SLAs, contract terms, Forrester citations.
17. https://www.squarespace.com/pricing — four website plans (CAD), AI credits, AI Visibility, contributors, fees.
18. https://machalliance.org/ — Alliance positioning, Agent Ecosystem 2026 charter, Agent Solutions Hub, certification pitch.
19. https://machalliance.org/insights-hub/mach-alliance-caps-transformative-2025 — 2025 recap, "over 100 organizations" (via search extract).
20. https://www.64labs.com/articles/what-happened-to-the-mach-alliance — secondary critique of MACH/composable framing.

**Not reachable in this pass:** `wix.com/plans-pricing` (404), `wix.com/plans` (body exceeded fetch limit),
`payloadcms.com/pricing` (404), and the web-search engine after the first four queries (rate limit). All such
gaps are listed under Unverified rather than filled from memory.
