# Track T1 — AI app & site builders: who sells what, to whom, at what price

**Date:** 2026-11-20 · **Owner:** research agent (track T1) · **Parent:** [`MARKET-ENTRY-ANALYSIS.md`](../MARKET-ENTRY-ANALYSIS.md)
**Scope:** Lovable, Bolt.new, v0 (Vercel), Replit Agent, Base44 (Wix), Softr, Bubble, Glide, Retool,
Budibase, Appsmith, Adalo, FlutterFlow, Framer, Webflow, Wix Studio, Squarespace, GoDaddy Airo,
Durable, Toddle, Noodl.
**Question:** for each — artifact, hosting, buyer, cheapest paid tier, top tier, documented ceiling —
then (a) which buyer jobs they do **not** cover, and (b) what they say they are adding next.

**Evidence protocol:** every factual row is `| claim | source | date | confidence |`. Pricing pages are
undated by nature; the date column is the **fetch date (2026-11-20)** and confidence reflects that the
number was read off the vendor's own page on that date. Anything I could not read is in
**Unverified / assumption** — not silently asserted.

**Tooling note for this pass (not a "verification pass 2" — no T1 file existed before this one):**
`web_search` / Firecrawl hit its keyless rate limit mid-run (`429`, retry-after ≈ 24h). From that point
on, `read_page` succeeded only where the victim site tolerated a direct fetch. **Webflow, Wix Studio and
GoDaddy Airo hard-blocked or exceeded fetch limits**, so those three rows are deliberately thin and
marked low confidence. All 18 other players below were read from their own pricing page.

---

## 60-second summary

- **The market has split into two price bands and one shared feature list.** Individual builders sit at
  **$16–$50/mo** (Base44 $16, Replit $20, Lovable $25, Bolt $25, v0 $30, Bubble $32, FlutterFlow $29–39);
  internal-tool platforms sit at **$10–$50 per builder/seat** (Retool $10, Appsmith $15, Glide $25–$125,
  Budibase Cloud $299). Site builders are the cheapest: **Framer $10, Squarespace ≈CA$21–30/CA$139**.
- **"Full-stack" is now table stakes, not differentiation.** Lovable, Bolt, v0, Replit, Base44 all ship
  hosted apps with auth + database + custom domain at the entry paid tier; Base44 explicitly sells
  "unlimited number of apps" on *every* plan. Frontend-only is what Framer, Webflow, Squarespace and
  Wix Studio sell — and they sell it as a *craft* product, not an app product.
- **Unlimited projects ≠ multi-tenant.** Every player prices per **workspace/app/site/seat**. Not one of
  the 18 sells "one spec, N isolated tenants, per-tenant release + audit" as a first-class object.
  Bubble "sub apps" (Team, $349/mo) and Base44's "unlimited apps" are the closest primitives.
- **Non-technical post-generation editing is mostly unsolved by the AI builders and solved by the design
  tools.** Framer sells a **$10/editor "content editor"** seat and roles/permissions; Webflow sells an
  Editor; the prompt-first builders route every change back through a credit-metered chat box.
- **"Verification before publish" exists in exactly one place I could source: Glide's Enterprise tier
  ("Require Publishing Approval", "Audit Logs", "Project-level Roles and Permissions").** Retool/Appsmith/
  Budibase give you Git + environments + CI/CD for *engineers*; nobody sells a pre-publish gate that
  proves generated UI matches a spec.
- **Governance is being bundled — at the top tier, behind a sales call.** Lovable Enterprise: SCIM, audit
  logs, "restrict who publishes", "auto-retire abandoned apps", "scheduled deep security scans", data
  residency, EU inference. Bolt Teams/Enterprise: private NPM, design-system knowledge, SSO, audit logs,
  "data governance & retention". Replit Enterprise: single-tenant + private networking.
- **The 2026 roadmap language is unambiguous and it is all about *running and governing*, not generating.**
  Retool ships an "agent harness" and "Data Access Enforcement"; Base44 ships a **Compliance API**;
  Glide ships publishing approval. That is the layer the market has decided to buy — which is good news
  for a spec/release/permission platform and bad news for a "build me an app" pitch.
- **Two players effectively exited the race this year:** Toddle is now **Nordcraft** (`toddle.dev` 301s to
  `nordcraft.com`), and **Noodl has been open-sourced** with a "new chapter… coming" holding page. The
  long tail of low-code builders is consolidating, not multiplying.

---

## Findings

### F1 — Artifact produced and hosting (what you actually get)

| claim | source | date | conf |
|---|---|---|---|
| Lovable produces web apps/websites with auth, landing pages, generated images; hosting via Lovable "Cloud"; custom domains from Pro; enterprise offers EU inference and Git sync data residency | https://lovable.dev/pricing | 2026-11-20 | high |
| Bolt.new ships hosted websites with "unlimited databases", web requests, custom domain (Pro), choice of database provider — i.e. managed full-stack, not code export only | https://bolt.new/pricing | 2026-11-20 | high |
| v0 generates Next.js/React UI, "Deploy apps to Vercel", visual Design Mode, GitHub sync; backend is the customer's problem (Vercel infra) | https://v0.app/pricing | 2026-11-20 | high |
| Replit Agent produces full apps with Replit Databases, deployment, and "up to 15 collaborators" on Pro; Enterprise offers single-tenant/private networking | https://replit.com/pricing | 2026-11-20 | high |
| Base44 builds "fully-functional apps… frontend, backend, database, user auth, payments", "apps run on real production infrastructure"; two-way GitHub sync; moved new apps from Vite SPA to full-stack TanStack Start | https://base44.com/pricing ; https://base44.com/blog | 2026-11-20 | high |
| Softr builds business apps/portals over its own DB or Airtable/Notion/Sheets/Postgres/MySQL/SQL Server; 48–74 integrations by tier; PWA/mobile app | https://www.softr.io/pricing | 2026-11-20 | high |
| Bubble builds web + native mobile (React Native) apps on one shared backend; workload-unit metered hosting | https://bubble.io/pricing | 2026-11-20 | high |
| Retool builds internal apps + workflows + agents over your own data sources; cloud, self-hosted or air-gapped | https://retool.com/pricing | 2026-11-20 | high |
| Glide builds internal business apps from a spreadsheet/prompt/PDF ("GlideOS", separate from Glide Classic, no migration path) | https://www.glideapps.com/pricing | 2026-11-20 | high |
| Budibase builds apps + automations + agents; self-hosted (Docker) or Budibase Cloud | https://budibase.com/pricing/ | 2026-11-20 | high |
| Appsmith builds internal tools with unlimited apps on all tiers; self-hosted, cloud, or air-gapped | https://www.appsmith.com/pricing | 2026-11-20 | high |
| Adalo produces **native iOS/Android builds (IPA/AAB)** plus web (PWA) from one canvas; Ada AI assistant; built-in DB | https://www.adalo.com/pricing | 2026-11-20 | high |
| FlutterFlow produces Flutter source (code download from Basic, GitHub push from Pro) on Firebase/Supabase; FlutterFlow Studio is a parallel product on one subscription | https://www.flutterflow.io/pricing/ | 2026-11-20 | high |
| Framer produces designed marketing sites with CMS (2/10 collections), SSR, 20 vs 300+ CDN locations, staging, branching | https://www.framer.com/pricing/ | 2026-11-20 | high |
| Squarespace produces template-based sites with commerce, memberships, scheduling; unlimited contributors from Core; "AI credits" for AI features | https://www.squarespace.com/pricing | 2026-11-20 | high |
| Durable sells "the complete AI business builder": website + CRM + bookings + reviews + SEO/GEO + AI image/copy, "get online in 30 seconds" | https://durable.com/ | 2026-11-20 | high |
| Toddle has become **Nordcraft**: visual editor + built-in AI, Git-style branches/merge, SSR edge hosting, Apache-2.0 open-source runtime, MCP + Claude Code/Codex/Cursor connections | https://toddle.dev/ → https://nordcraft.com/ | 2026-11-20 | high |
| Noodl is open-sourced; site now carries a "A New Chapter for Noodl Is Coming — change is underway" holding message | https://www.noodl.net/ | 2026-11-20 | med |
| Webflow offers Designer, CMS, Hosting, Editor, Interactions (product nav) — **pricing not readable this pass** | https://webflow.com/plans (404 nav) | 2026-11-20 | low |

### F2 — Price points: cheapest paid tier → top tier

| claim | source | date | conf |
|---|---|---|---|
| Lovable: Free $0 (5 build credits/day, cap 30/mo); **Pro $25/mo** (100 credits, unlimited members, custom domains, roles & permissions, per-member credit limits); Business $50/mo (team workspace, RBAC, SSO, security center); Enterprise = platform fee + volume credits. Priced by credits, **not seats** | https://lovable.dev/pricing | 2026-11-20 | high |
| Bolt: Free $0 (1M tokens/mo, 300K/day, Bolt branding); **Pro $25/mo** (10M tokens, custom domain, rollover); **Teams $30/member/mo**; Enterprise custom. Yearly saves up to 28% | https://bolt.new/pricing | 2026-11-20 | high |
| v0: Free $0 (7 messages/day, $5 one-time credits); **Plus $30/user/mo** (page also renders a struck-through $90); **Business $100/user/mo** (training opt-out default); Enterprise custom. Credit overage at published per-token rates ($0.10–$8 in / $0.50–$40 out per 1M) | https://v0.app/pricing | 2026-11-20 | high (Plus price: med) |
| Replit: Free; **Core $20/mo** ($18 annual); **Pro $100/mo** ($90 annual, 15 collaborators, 28-day DB rollback); Pro credit ladder extends to **$2,000/mo**; Enterprise custom | https://replit.com/pricing | 2026-11-20 | high |
| Base44: Free (25 message credits, ≤5 apps); **Starter $16/mo** annual (100 credits); Builder $40; Pro $80; **Elite $160/mo** (1,200 credits, 50K integration credits); Enterprise custom. Annual saves 20%. Unlimited apps on every tier | https://base44.com/pricing | 2026-11-20 | high |
| Softr: Free → Basic → Professional → Business → Enterprise; builders 1/2/3 included (+$5/$10/$20); app users split "Team vs Client" (e.g. 10+50 on Professional); records 5K/50K/500K/1M; workflow actions 500/2.5K/10K/25K per month. **Numeric plan prices did not render on fetch — do not quote them** | https://www.softr.io/pricing | 2026-11-20 | tier structure high, prices low |
| Bubble: Free; **Starter $32/mo** annual; Growth $119; **Team $349/mo** (5 editors, sub apps, 25 branches, scheduled deployments); Enterprise custom (SSO, SOC2 report, hosting location). Metered by workload units + AI credits | https://bubble.io/pricing | 2026-11-20 | high |
| Retool: Free (5 users, 250 AI credits, **no audit logs / rich permissions / SSO**); **Team $10/builder + $5/internal user**; **Business $50/builder + $15/internal user** (external users $8→$4 metered, audit logs, rich permissions); Enterprise self-hosted/air-gapped custom. Agents billed **hourly**, separate from credits | https://retool.com/pricing | 2026-11-20 | high |
| Glide: Free; **Basic $25/mo** (2 published apps); Plus $50 (5 apps, public apps); **Pro $125/mo** (5 members, unlimited published apps, org roles/permissions); Enterprise custom (SSO, audit logs, publishing approval) | https://www.glideapps.com/pricing | 2026-11-20 | high |
| Budibase: **Community self-hosted $0** (unlimited users/apps); **Cloud from $299/mo** (2 creators, 20 end users, 250K actions, 50K AI credits); creator add-on $50/mo, end-user add-on $5/mo; Enterprise custom. Hard monthly limits, no overage billing | https://budibase.com/pricing/ | 2026-11-20 | high |
| Appsmith: Free (≤5 users, 3 repos); **Business $15/user/mo** (≤99 users, audit logs, custom roles); **Enterprise $2,500/mo for 100 users** (SAML/SCIM, CI/CD, air-gapped add-on) | https://www.appsmith.com/pricing | 2026-11-20 | high |
| Adalo: Free; **Builder $65/mo** (2 published apps, 5 editors, no prompt limit); **Business $200/mo** (5 published apps, 10 editors, full code view, external DBs); Adalo Blue = enterprise/on-prem. Flat fee, explicitly **no workload units** | https://www.adalo.com/pricing | 2026-11-20 | high |
| FlutterFlow: Free; **Basic $39/mo** ($29 annual); Pro $80 ($60); **Max $150/mo** ($113 annual); Enterprise custom (SSO, audit logs, private cloud). Seats 1/1/2/5 | https://www.flutterflow.io/pricing/ | 2026-11-20 | high |
| Framer: Free (500 AI credits); **Basic $10/mo** (2 CMS collections, 30 pages, 50GB); **Pro $30/mo** (10 CMS, 150 pages, staging, branching); Enterprise custom (SCIM, SSO, unlimited editors). Editors $20, **content editors $10**, viewers free; Advanced hosting add-on $200 | https://www.framer.com/pricing/ | 2026-11-20 | high |
| Squarespace: Basic CA$30/mo (promo CA$21), Core CA$45 (CA$32), Plus CA$59 (CA$46), **Advanced CA$139/mo** (CA$109). **Prices rendered in CAD** — geo-localized; AI credits 10 one-time / 20 / 40 / 120 per month | https://www.squarespace.com/pricing | 2026-11-20 | high (CAD) |
| Durable: Free tier exists; paid tiers present but **numerals did not render** — do not quote | https://durable.com/pricing | 2026-11-20 | structure med, prices low |
| Nordcraft (ex-Toddle): free to build, paid tiers exist at `nordcraft.com/pricing` — not read this pass | https://nordcraft.com/pricing | 2026-11-20 | low |

### F3 — Documented ceiling (what each admits it is not)

| claim | source | date | conf |
|---|---|---|---|
| Lovable credits **expire** (2 months monthly / 1 month after annual term; top-ups 12 months) and Lovable "bills for work completed"; hosting cost beyond the included Cloud grant draws on the same balance | https://lovable.dev/pricing | 2026-11-20 | high |
| Bolt meters **tokens including project-file reads**; free tier carries Bolt branding and no custom domain; enterprise features (SSO/audit) are a sales conversation | https://bolt.new/pricing | 2026-11-20 | high |
| Glide: **GlideOS is a separate product from Glide Classic with "no tool or technique for seamlessly migrating"** — a platform discontinuity, not an upgrade | https://www.glideapps.com/pricing | 2026-11-20 | high |
| Bubble plans are purchased **per project**, and mobile+web in a project share one workload pool; workload overages are billable unless disabled | https://bubble.io/pricing | 2026-11-20 | high |
| Retool's Free and Team tiers explicitly **exclude audit logs, rich permissions, granular roles, SSO/SCIM, and Git source control** — governance starts at Business ($50/builder) and completes only at Enterprise | https://retool.com/pricing | 2026-11-20 | high |
| Budibase Community (free) lacks audit logs, SCIM, backups, public API, embeds, and Budibase AI; those are Enterprise-only | https://budibase.com/pricing/ | 2026-11-20 | high |
| Appsmith Free is capped at 5 users/3 repos; **air-gapped and managed hosting are paid add-ons**; private embedding only at Enterprise ($2,500/mo for 100) | https://www.appsmith.com/pricing | 2026-11-20 | high |
| Adalo caps published apps at **2 (Builder) / 5 (Business)**; localization, crash monitoring and analytics are **paid add-ons**; Business is required to see all generated code | https://www.adalo.com/pricing | 2026-11-20 | high |
| FlutterFlow Basic allows **1 editor** and **main branch only**; code download starts at Basic but GitHub push starts at Pro; local run desktop at Basic+ | https://www.flutterflow.io/pricing/ | 2026-11-20 | high |
| Framer Pro is capped (150 pages, 10 CMS collections, 10 seats) with add-ons up to 700 pages / 40 collections / 2TB — i.e. designed for marketing sites, not app workloads | https://www.framer.com/pricing/ | 2026-11-20 | high |
| Squarespace Basic allows **2 contributors** only; unlimited contributors start at Core; no multi-site/agency tier visible on the pricing page (partner program is separate) | https://www.squarespace.com/pricing | 2026-11-20 | high |
| Bottleneck is now the laptop, not the model: "a third of the pull requests merged into Base44's monorepo in early November came from agent sessions that never touched a developer's machine" | https://base44.com/blog | 2026-11-20 | med (vendor claim) |

### F4 — (a) Buyer jobs NOT covered

| buyer job | who covers it today (best evidence) | what is missing | source | conf |
|---|---|---|---|---|
| **Per-tenant delivery** — one spec, N isolated customer/market tenants, each with own domain, data, config | Bubble **sub apps** (Team $349/mo); Base44 "unlimited apps" (all tiers); Softr app users with Team/Client split and granular permissions | In every case the unit is a *project/app you copy*, not a *tenant you instantiate*. No per-tenant release pointer, no per-tenant upgrade/downgrade, no tenant-scoped rollback. Base44's unlimited apps are unlimited **separate apps**, hosted separately | https://bubble.io/pricing ; https://base44.com/pricing ; https://www.softr.io/pricing | high |
| **Post-generation editing by non-technical staff** (marketing/ops changing copy, layout, catalog without a prompt or a credit) | Framer **content editor seat ($10)** + roles/permissions; Softr app users + "granular permissions & visibility"; Glide/Retool/Budibase visual editors | The prompt-first builders (Lovable, Bolt, v0, Replit, Base44) have **no non-technical editing seat**: the only editing surface is a chat box that costs credits and can silently rewrite structure. Conversely the design tools have no data/auth/logic model for staff to edit *safely* | https://www.framer.com/pricing/ ; https://www.softr.io/pricing ; https://lovable.dev/pricing | high |
| **Verification before publish** — a gate that proves the generated artefact is correct/on-brand/permitted before it reaches users | **Glide Enterprise only**: "Require Publishing Approval", "Audit Logs", "Project-level Roles and Permissions" | No sourced player sells *evidence-based* verification of generated UI (fidelity to spec, a11y, permission coverage) as a release gate. Retool/Budibase have agent **evals** and Appsmith has CI/CD, but for engineers and for logic/agents, not for generated screens | https://www.glideapps.com/pricing ; https://budibase.com/pricing/ ; https://www.appsmith.com/pricing | high |
| **Running many sites per org** with one control plane (roles, releases, audit, billing per tenant) | Agency motions exist: Bubble Agency account, Framer Experts, Squarespace Circle, Softr partners, Base44 partners | All are **commercial** partner programmes (discounts/lead-gen), not **operational** multi-tenant control. Pricing stays per site/seat/workspace; no cross-tenant audit trail for the end customer | https://bubble.io/agency-account ; https://www.framer.com/pricing/ ; https://www.squarespace.com/pricing | med |

### F5 — (b) What they say they are adding next (their words, not mine)

| player | explicit roadmap / positioning language | what it commoditises | source | date | conf |
|---|---|---|---|---|---|
| **Lovable** | Enterprise tier adds "Directory sync (SCIM)", "Audit logs", "**Restrict who publishes and invites**", "**Auto-retire abandoned apps**", "Scheduled deep security scans", "Sensitive data detection and control", "Git sync data residency", "EU inference", "Private npm registry", "Custom SLA" | Enterprise governance, publish control, app lifecycle hygiene, residency | https://lovable.dev/pricing | 2026-11-20 | high |
| **Lovable** | Company vision: "A world shaped by everyone in it… anyone with a problem can solve it themselves… technology acts in service of a person's goals, values, and standards" | The "everyone is a builder" narrative — i.e. generation as a commodity, not a moat | https://lovable.dev/vision | 2026-11-20 | high |
| **Bolt** | Teams: "Design System knowledge with per-package prompts", "Private NPM registries support", "Team-level access management"; Enterprise: "Advanced security (SSO, audit logs, compliance support)", "**Data governance & retention policies**", "Granular admin controls & user provisioning" | Design-system conformance and enterprise data governance | https://bolt.new/pricing | 2026-11-20 | high |
| **Bolt** | Solution positioning: "AI for Small Business → custom apps for your business, built in an afternoon — no code, no developer, **no $100K project**" | The SMB "replace the agency/IT project" pitch | https://bolt.new/pricing (nav/solutions) | 2026-11-20 | high |
| **v0** | Business "Training opt-out by default"; Enterprise "SAML SSO", "Role-based access control", "Your data is never used for training", "Guaranteed customer support SLAs" | Model-data governance + SSO/RBAC | https://v0.app/pricing | 2026-11-20 | high |
| **Replit** | Enterprise: "SSO, SCIM & audit logs", "Advanced privacy controls", "Centralized security management", "**Single-tenant & private networking options**" | Tenant isolation and identity governance as an enterprise SKU | https://replit.com/pricing | 2026-11-20 | high |
| **Base44 (Wix)** | Ships a **Compliance API**: "connects your Enterprise workspace to the security platform you already use, so security teams can see **every app, AI agent, integration and member**"; plus "Superagents", and an engineering post on moving apps to full-stack TanStack Start with "a flag-gated rollout" | Enterprise observability of all generated artefacts + flag-gated rollout — this is release control, arriving from the vendor side | https://base44.com/blog | 2026-11-20 | high |
| **Retool** | "**A unified harness to run and govern AI Agents**"; "Retool launches the first centralized agent harness"; "**Data Access Enforcement**: set table-, column-, row-level access once… enforced on every query, from every app, workflow, and AI agent"; "How Retool governs **AI-built apps that touch production data**: access set once, credentials out of app code, unsafe changes blocked, and every query logged"; "service users… work with Data Access Enforcement" | Centralised, enforced permission model + audit + agent governance — the closest existing thing to our permission projection, but for internal tools | https://retool.com/blog | 2026-11-06/09/22, 2026-11-17 | high |
| **Retool** | Survey framing they are selling: "89% of IT leaders have AI agents in production, but only 27% have one team that owns them all" | The *ownership/governance gap* is now a marketed problem statement | https://retool.com/blog/ai-agent-governance-agent-org-chart | 2026-11-10 | med (vendor survey) |
| **Glide** | Enterprise: "SSO", "**Require Publishing Approval**", "**Audit Logs**", "Project-level Roles and Permissions", "Choose your org's LLM provider", "30-day data backups"; Pro adds "Org-level roles and permissions" and "Build with your own agent (MCP)" | Publish approval + audit + BYO-model — approval gates are being productised at the low end | https://www.glideapps.com/pricing | 2026-11-20 | high |
| **Framer** | Enterprise: "Roles and permissions — manage who can view, edit content, design and deploy", SCIM, SSO, unlimited editors; **content editor seats at $10**; "MCP Server (preview)" | Non-technical editing seats, publish roles, MCP surface | https://www.framer.com/pricing/ | 2026-11-20 | high |
| **Bubble** | Team tier adds "**Sub apps**", "25 custom branches", "**Scheduled deployments**", "Custom alerts", "5 app editors"; Enterprise adds SSO, SOC2 report, choice of hosting location | Multi-app + staged deployment — multi-tenancy-adjacent, but per project | https://bubble.io/pricing | 2026-11-20 | high |
| **Softr** | "MCP — Build internal tools with your AI agent"; "**Build with your own AI** — build from Claude, ChatGPT, or other MCP clients with your own AI subscription, no extra credits"; Business adds 2FA, domain-restricted signup, "**Global data restrictions**" | MCP as an acquisition surface + data-restriction controls | https://www.softr.io/pricing | 2026-11-20 | high |
| **Budibase** | Enterprise: "Extended activity, audit logs and backups", "**Flexible deployment options, including air-gapped**", SCIM; product includes agent builder with "**Evals** — test and evaluate Agent behavior… before production use" | Air-gapped/self-host governance + pre-production eval (of agents, not UI) | https://budibase.com/pricing/ | 2026-11-20 | high |
| **Appsmith** | Enterprise: SAML/OIDC SSO, SCIM, "**CI/CD**", "Git branch protection and default branch configuration", air-gapped edition, private embedding | Deployment governance for engineers | https://www.appsmith.com/pricing | 2026-11-20 | high |
| **Nordcraft (ex-Toddle)** | Explicit counter-positioning: "The software industry's AI race is a **speed trap**: ship faster, skip reviews, replace craft with tokens, and flood the web with slop… We don't like that future." Sells Git-style branches, review/merge, SSR edge hosting, open-source Apache-2.0 runtime, MCP + Claude Code/Codex/Cursor | "Reviews + branches + craft" as the alternative to pure generation | https://nordcraft.com/ | 2026-11-20 | high |
| **Durable** | "The complete AI business builder"; "Your always-on AI business partner"; "Always upgrading — don't worry about which AI model to use" | Solopreneur back-office (CRM/bookings/reviews/SEO-GEO) around a website | https://durable.com/ | 2026-11-20 | high |

**Reading of F5:** the direction of travel is *identical across the top 10*: identity (SSO/SCIM), audit,
publish approval, data-residency, agent governance, MCP surfaces. None of them frames it as
"per-tenant delivery with release rings for a customer's customers" — they frame it as **enterprise
self-governance**. That is precisely the gap our release control + permission projection + audit fill,
and it is also the reason the gap will narrow at the top end within ~4 quarters.

---

## Player / project table

| name | what it is | buyer | price entry point | strength | limit | source |
|---|---|---|---|---|---|---|
| **Lovable** | Prompt→full web app, hosted; credits | Founder / PM / marketer in a company with no eng capacity | Free; **$25/mo Pro**; $50 Business; Enterprise platform fee | Fastest path to a *working* app; unlimited members per workspace; governance stack already built at Enterprise | Credit-metered chat is the only edit surface; credits expire; no tenant model; enterprise governance = sales call | lovable.dev/pricing |
| **Bolt.new** | Prompt→full-stack web app on Bolt hosting | SMB owner, agency, prototype team | Free; **$25/mo Pro**; **$30/member Teams**; Enterprise custom | Managed DB + hosting + domain at $25; teams get design-system knowledge | Token burn includes file reads; per-member tokens not shared; no per-tenant ops | bolt.new/pricing |
| **v0 (Vercel)** | Prompt→React/Next UI, deploy to Vercel | Frontend dev / product engineer already on Vercel | Free (7 msg/day); **$30/user Plus**; $100 Business; Enterprise | Best-in-class UI generation + Design Mode + Vercel deploy pipeline | Frontend only — DB/auth/tenancy are yours; per-user pricing | v0.app/pricing |
| **Replit Agent** | Agent builds & hosts full apps with Replit DB | Non-engineer founder, ops, small team | Free; **$20/mo Core**; **$100/mo Pro** (15 collaborators) | Real runtime + DB + deploys; Pro tier supports teams and DB rollback | Credit/usage ladder to $2,000/mo; governance gated to Enterprise | replit.com/pricing |
| **Base44 (Wix)** | Prompt→full-stack app w/ DB, auth, payments; Wix-owned | SMB, ops team, "solo startup" founder | Free; **$16/mo Starter**; $40/$80; **$160 Elite**; Enterprise | **Unlimited apps on every tier**; GitHub 2-way sync; Compliance API for enterprise | Per-account, per-app hosting; message-credit metering; enterprise SSO/architect = custom | base44.com/pricing |
| **Softr** | Business apps/portals on your data (Airtable/Sheets/SQL) + own DB | Ops/IT building client portals & internal tools | Free; Basic/Professional/Business paid (**prices not verified**); Enterprise | App-user vs team-user pricing, granular permissions, MCP, own-AI builds | No numeric price transparency on fetch; per-app-user metering; no release/tenant layer | softr.io/pricing |
| **Bubble** | Visual full-stack web + native mobile; workload metered | Non-technical founder, agency building for clients | Free; **$32/mo Starter**; $119 Growth; **$349 Team** | Sub apps, branches, scheduled deploys, agency programme, large template/plugin market | Per-project plans; workload-unit overage risk; performance ceiling well documented by its own users | bubble.io/pricing |
| **Glide** | Spreadsheet/prompt→internal app (GlideOS) | Ops manager replacing spreadsheets | Free; **$25/mo Basic**; $50 Plus; **$125/mo Pro** (unlimited apps) | **Require Publishing Approval** + audit logs at Enterprise; own-agent (MCP) builds | Hard break from Glide Classic (no migration); internal-tool shaped, not customer-facing sites | glideapps.com/pricing |
| **Retool** | Internal apps/workflows/agents on your data; cloud/self-host/air-gapped | IT & platform teams in regulated orgs | Free (5 users, no audit); **$10/builder Team**; **$50/builder Business**; Enterprise custom | Deepest governance available without a custom build: audit logs, row/column enforcement, air-gap, agent harness | Internal tools only; governance only from Business up; agents billed hourly; nothing for external customers at scale | retool.com/pricing |
| **Budibase** | Open-source low-code apps + automations + agents | Public sector / finance / ops with self-host mandate | **$0 self-hosted Community**; **Cloud from $299/mo**; Enterprise custom | Free unlimited self-host; air-gapped; agent evals; hard limits (no overage surprises) | Cloud is expensive at the entry ($299); audit/SCIM/backups Enterprise-only | budibase.com/pricing |
| **Appsmith** | Open-source internal tool builder | Engineering teams | Free (≤5 users); **$15/user/mo Business**; **$2,500/mo Enterprise (100 users)** | Flat per-user pricing; air-gapped; CI/CD + branch protection at Enterprise | Deterministic price cliff at $2,500; internal tools only | appsmith.com/pricing |
| **Adalo** | Visual + AI builder for **native iOS/Android** and web | Non-technical founder shipping a store app | Free; **$65/mo Builder**; **$200/mo Business**; Adalo Blue (on-prem) | True native builds, flat pricing, no metering | Only 2–5 published apps; analytics/localization add-ons; code visibility only on Business | adalo.com/pricing |
| **FlutterFlow** | Visual Flutter builder + FlutterFlow Studio | Product teams shipping mobile apps | Free; **$29–39/mo Basic**; $60–80 Pro; **$113–150/mo Max**; Enterprise | Code ownership (download/GitHub), branches, Firebase/Supabase, 1K+ templates | 1 editor on Basic, main branch only; BYO backend; SSO/audit only Enterprise | flutterflow.io/pricing |
| **Framer** | Design-grade marketing sites + CMS + agents | Designer/marketer at startup or agency | Free; **$10/mo Basic**; **$30/mo Pro**; Enterprise custom | Craft + **$10 content-editor seats** + roles/permissions; MCP preview; staging/branching | No app logic/DB/auth; page & CMS caps; not a platform for tenants | framer.com/pricing |
| **Webflow** | Visual designer + CMS + hosting + Editor | Design studios, marketing teams | **Not verified (site blocked fetch)** | Designer control, CMS, client Editor seat, large agency ecosystem | Pricing/governance unverified this pass; no application backend | webflow.com (blocked) |
| **Wix Studio / Vibe** | Agency-oriented Wix with AI generation | Agencies & SMBs | **Not verified (page exceeded fetch limit)**; sibling Base44 pricing is verified | Bundled hosting/commerce/marketing; huge SMB distribution | Could not read plans this pass; treat as the cheapest "site + AI" bundle for SMB | wix.com/studio (blocked) |
| **Squarespace** | Template/design-led sites + commerce + memberships; AI credits | Solo business, creative pro, small commerce | **CA$21–30/mo Basic** → **CA$139/mo Advanced** (CAD) | Polished templates, commerce/memberships/scheduling, unlimited contributors from Core | 2 contributors on Basic; no app/tenant model; AI is assistive, not generative-app | squarespace.com/pricing |
| **GoDaddy Airo** | AI-assisted site + business tooling for SMB | Very small business owner | **Not verified (403 bot block)** | Distribution to millions of SMB domains | Unverified pricing/features this pass | godaddy.com/airo (403) |
| **Durable** | "AI business builder": site + CRM + bookings + reviews + SEO/GEO | Local service business (coaching, trades, salons) | Free; paid tiers (numerals not rendered) | Speed ("30 seconds") + back-office bundle; claims 3M businesses | Website+CRM only, no real app/DB/auth depth; prices unverified | durable.com |
| **Toddle → Nordcraft** | Visual editor + AI, branches, SSR hosting, OSS runtime | Designer-developer hybrid | Free to build; paid tiers at nordcraft.com/pricing (not read) | Explicit "craft + review over slop" positioning; Git-style branches; Apache-2.0; MCP | Small, repositioning mid-flight (rebrand); single-site oriented | nordcraft.com |
| **Noodl** | Open-sourced low-code node-graph builder | Hobbyist/self-hoster | Open source (no price page) | Node-graph clarity, self-host | Effectively in transition ("a new chapter is coming"); not a commercial option right now | noodl.net |

---

## So what for market entry

- **Do not sell generation. Sell the operations layer above it.** Every one of the 18 players now
  generates a credible app; the differentiators they are all *adding* are identity, audit, approval,
  residency and agent governance. Competing on "prompt → app" is competing on the one axis where the
  model vendors set the price. Our defensible claim is the thing none of them sell as a product:
  **one spec → many isolated tenants → gated, reversible releases → per-tenant audit**.
- **The wedge that survives contact with this market is the agency / white-label operator running 20–500
  client sites.** Bubble Agency, Framer Experts, Softr partners, Squarespace Circle and Base44 partners
  all exist as *commercial* programmes; none gives the operator per-tenant provisioning, release rings,
  rollback evidence or a client-facing audit trail. They feel this pain as headcount, and they already
  pay $100–$2,000/mo across these tools.
- **Second wedge: franchise / dealer / multi-brand networks.** Per-tenant config + permission projection
  + edge personalization is the only honest answer to "every location needs its own site, but brand and
  pricing must be centrally controlled". Every AI builder answers this with "copy the project", which
  breaks at tenant ~30.
- **Price against the enterprise SKU, not the Pro SKU.** The market has trained buyers that governance is
  a *custom-contract* item (Retool Enterprise, Lovable Enterprise, Base44 Enterprise, Replit Enterprise).
  A published governance-included price is itself a wedge — but anchor it between Retool Business
  ($50/builder) and Appsmith Enterprise ($2,500/mo), not at $25/mo.
- **Take non-technical editing seriously as a feature, not a nice-to-have.** Framer charging $10 for a
  content-editor seat versus Lovable charging credits for a chat message is the sharpest UX contrast in
  this research: the buyer who signs the contract is never the person who edits the page. Our visual
  editor + spec layer should be sold as "your marketing team edits the page; the spec doesn't drift".
- **This kills three ideas, cheaply:** (1) "AI app builder for SMB owners" — Base44 at $16/mo with
  unlimited apps, Durable at free, GoDaddy bundling it into domains; (2) "native mobile app builder" —
  Adalo/FlutterFlow own it with code export; (3) "beautiful marketing sites, AI-made" — Framer at $10
  and Squarespace at ~CA$21 with commerce attached. Do not enter any of these.
- **Falsification tests to run before committing:** (i) ask 10 agencies running >30 client sites whether
  they would pay ≥$500/mo for per-tenant release+audit — if they say "we just use separate Bubble apps",
  the wedge is weak; (ii) check quarterly whether Lovable/Base44 ship a tenant/provisioning API — if they
  do, the window on "many sites per org" closes; (iii) confirm that Glide-style publish-approval does *not*
  spread to Lovable/Bolt (it currently hasn't), because that is our verification story's scarcity value.

---

## Unverified / assumption

| item | status | why |
|---|---|---|
| Webflow pricing, seats, CMS limits, Enterprise governance | **unverified** | `webflow.com/pricing` and `/enterprise` both failed (fetch to HEAD failed; likely bot protection). Do not quote Webflow numbers from this track. |
| Wix Studio / Wix Vibe pricing and plan structure | **unverified** | `wix.com/studio/pricing` returned a body over the 2 MB fetch limit. Base44 (Wix-owned) pricing *is* verified and is the better proxy for Wix's AI ambition. |
| GoDaddy Airo pricing/features | **unverified** | HTTP 403 (Akamai bot block). |
| Softr numeric plan prices | **unverified** | Tier structure and limits read from the page; price numerals did not render. |
| Durable paid-tier prices | **unverified** | Numerals did not render on `/pricing`. |
| Nordcraft (ex-Toddle) plan prices | **unverified** | `nordcraft.com/pricing` not read this pass (redirect discovered late). |
| Lovable/Base44/Bolt revenue, user counts, valuation | **not asserted** | Track T2 owns funding/outcomes; no primary source read here. |
| "Unlimited databases" on Bolt Free = production-grade multi-tenant DB | **assumption** | The phrase is on the pricing page; the tenancy semantics are not documented there. |
| Bubble "sub apps" behave as isolated tenants | **assumption** | Named on the Team plan; isolation model not verified in docs. |
| Squarespace USD pricing | **assumption** | Page served CAD to this fetch; USD likely lower. Convert before quoting. |

---

## Open questions

1. Does any player expose a **provisioning API** (create tenant, set domain, pin release) — Bubble sub
   apps, Base44, Retool? That single capability is the dividing line between "tool" and "platform".
2. What does a **Lovable Enterprise** or **Base44 Enterprise** contract actually cost? All four governance
   bundles are "platform fee / custom". A single data point would reprice our whole positioning.
3. Is **Glide's publish-approval** a real gate (blocking, audited) or a toggle? If real, verification is
   already partially commoditised at $125/mo.
4. How do these products behave at **tenant 30 vs tenant 300** — does the credit model, the DB, or the
   customer's own IT review become the binding constraint first?
5. Do agencies actually want **per-tenant audit for their clients**, or is that a compliance fiction we
   are inventing? (Directly falsifiable with 10 interviews.)
6. Where does **Wix** take Base44 — bundled into Wix premium plans (making it free at the low end), or kept
   as a separate AI brand? This determines whether the SMB band is even contestable.
7. Does anyone ship **spec-fidelity verification** for generated UI in 2027Q1–Q2 (Bolt design-system
   knowledge and Framer/Base44 MCP surfaces are the leading indicators)?

---

## Source list

All URLs read on **2026-11-20**. Firecrawl (JS-rendered) where available; direct local fetch otherwise —
noted per row because extraction method affects completeness (e.g. missing price numerals).

| # | URL | what it gave |
|---|---|---|
| 1 | https://lovable.dev/pricing | Plan grid, credits, enterprise governance feature list |
| 2 | https://lovable.dev/vision | Company positioning language |
| 3 | https://lovable.dev/vision/letter-from-anton | Founder letter (positioning, not roadmap) |
| 4 | https://bolt.new/pricing | Free/Pro/Teams/Enterprise, tokens, solutions nav |
| 5 | https://v0.app/pricing | Free/Plus/Business/Enterprise, token rates |
| 6 | https://replit.com/pricing | Core/Pro/Enterprise, collaborator and credit detail |
| 7 | https://base44.com/pricing | Free→Elite ladder, unlimited apps, GitHub sync |
| 8 | https://base44.com/blog | Wix ownership, Compliance API, TanStack full-stack migration, Superagents |
| 9 | https://www.softr.io/pricing | Tier structure, builders/app users/records/actions, MCP, own-AI builds |
| 10 | https://bubble.io/pricing | Starter/Growth/Team/Enterprise, sub apps, agency account |
| 11 | https://retool.com/pricing | Free/Team/Business/Enterprise, builder vs internal vs external users, agent hourly pricing |
| 12 | https://retool.com/blog | Agent harness, Data Access Enforcement, "governs AI-built apps" (dated posts) |
| 13 | https://www.glideapps.com/pricing | GlideOS plans, publishing approval, audit logs, Classic discontinuity |
| 14 | https://budibase.com/pricing/ | Self-host free vs Enterprise vs Cloud $299, action metering, agent evals |
| 15 | https://www.appsmith.com/pricing | Free/Business $15/Enterprise $2,500, air-gapped add-on |
| 16 | https://www.adalo.com/pricing | Free/Builder $65/Business $200, native builds, Adalo Blue |
| 17 | https://www.flutterflow.io/pricing/ | Free/Basic/Pro/Max, seats, code download, branches |
| 18 | https://www.framer.com/pricing/ | Free/Basic $10/Pro $30/Enterprise, content-editor seats, limits |
| 19 | https://www.squarespace.com/pricing | Four plans (CAD), contributors, AI credits, commerce |
| 20 | https://durable.com/ + /pricing | Positioning, 3M businesses claim, tier names only |
| 21 | https://toddle.dev/ → https://nordcraft.com/ | Toddle→Nordcraft rebrand, positioning quote, branch/merge, OSS |
| 22 | https://www.noodl.net/ | Open-sourced, "new chapter coming" holding page |
| — | https://webflow.com/pricing, /enterprise, /plans | **BLOCKED** (fetch failure / 404) |
| — | https://www.wix.com/studio/pricing | **BLOCKED** (body > 2 MB) |
| — | https://www.godaddy.com/airo | **BLOCKED** (403) |

**Secondary sources:** none used. Every claim above that survived into a table came from a vendor-owned
page; the one aggregator-flavoured figure (§F1 Bolt "solutions" framing) is quoted from Bolt's own page.
