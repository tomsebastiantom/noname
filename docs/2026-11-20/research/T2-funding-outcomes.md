# Track T2 — Capital, Valuations, ARR and Failures in This Category

**Status:** complete (pass 1 — file did not previously exist, so there is no verification-pass line)
**Date:** 2026-11-20
**Scope:** dated funding/outcome table 2024–2026 for AI app builders, site builders, headless CMS, commerce,
white-label/reseller platforms; the failure side (Builder.ai, security incidents, vibe-coding shutdowns);
and control-plane comparables (LaunchDarkly, Statsig, Braintrust, Vanta, Drata) as evidence about what
*governance* businesses are worth.
**Tested hypothesis (from MARKET-ENTRY-ANALYSIS §3):** funding concentrates in *distribution* and
*generation*, not in *governance of generated output*. If true, governance is either a feature (bad) or a
segment-specific moat (good).

**Method / verification notes**

- Tools: `web_search` worked for two calls, then hit a keyless rate limit; `read_page` fell back to a local
  fetch engine for the rest, and DuckDuckGo HTML result pages were used as a discovery index. Primary pages
  (company blogs, press releases) were read directly wherever possible. `web_fetch` was not used.
- Aggregator-only rows (PitchBook/Tracxn/Dealroom/Sacra/Specter and "ARR database" sites) are marked **low**.
  Rows resting on a company blog, press release, filing or top-tier outlet are **high**/**med**.
- **Data-quality catch #1:** Tracxn's commercetools profile states the company "is an acquired company".
  PitchBook lists only its 2021 Frontastic acquisition, and commercetools published fresh 2026 product and
  customer releases. Treated as an aggregator error, not an outcome.
- **Data-quality catch #2:** the most widely shared "vibe coding graveyard" list (Taskade, Apr 2026) states in
  its own text that its 14 named dead tools are **composites**, not real companies. It is therefore usable only
  for the *shape* of failure (≈half of 60+ 2025 entrants gone by Apr 2026), never as named evidence. Any deck
  quoting "14 dead AI app builders" by name is quoting fiction.

---

## 60-second summary

- **Capital concentrated in generation, hard, and then re-concentrated.** Four logos absorbed the category's
  equity: Lovable ($225M→$400M, $1.8B→$6.6B→**$13.3B**), Replit (**$400M at $9B**), Vercel (**$300M at $9.3B**),
  Bolt/StackBlitz (**$105.5M at ~$700M**, then flat for 22 months). Everything else in the category is either
  pre-2024 money or a discount.
- **The marks are growth-story marks, not margin marks.** On last disclosed ARR these are ~33–66x revenue
  (Lovable), ~46x (Vercel, on an aggregator estimate) and ~9–18x (Replit, on its own $1B target). No
  governance/control-plane comparable clears ~15x. That gap *is* the finding.
- **The content layer got re-priced downward.** Salesforce agreed to buy **Contentful** (announced 2026-06-01,
  closed ~2026-09-01) for a reported **$1.0–1.5B** versus a **$3B** 2021 valuation — a ~50–58% markdown. Sanity
  (~$171M raised) and Strapi (~$47–49M) have raised nothing new; the category's exit multiple is now set by a
  strategic, not a growth round.
- **The previous no-code generation stalled exactly when generation got cheap.** Bubble cut staff on
  **2026-11-17** with no number disclosed; Webflow, Retool, Framer and Softr show no new priced round in the
  window. The incumbent installed base is being orphaned (see also Microsoft retiring Power Apps App Builder on
  2026-11-30).
- **The failure side is real but less quotable than claimed.** Builder.ai is the verified collapse (insolvency
  May 2025, >$450M raised, revenue restated to roughly a quarter of prior figures). The vibe-coding "graveyard"
  numbers circulating are composites. Security, not insolvency, is the failure mode that actually hit the
  leaders: **CVE-2025-48757** (missing Supabase row-level security) exposed 170+ of 1,645 scanned Lovable apps,
  and Lovable spent April 2026 in a public dispute over a BOLA report.
- **Governance/control businesses do get funded and do get bought.** OpenAI paid **$1.1B** for Statsig (feature
  flags + experimentation) in Sept 2025; Braintrust raised **$80M at $800M** (Feb 2026) for AI evals; Vanta is
  at **$4.15B** (~14x ARR) for compliance evidence; LaunchDarkly sits at a **$3B** 2021 mark with **~$200M ARR**
  and two acquisitions. These are *cheaper, steadier, and acquirable* — the opposite profile to generation.
- **Implication:** the fundable wedge is not "build apps from a prompt". It is **control of generated output**
  sold against a named, expensive, already-happening incident class — permissions, release gating, evidence — at
  a 12–18x-ARR-shaped valuation, into buyers whose alternative is another CVE and another orphaned platform.

---

## Findings

### F1. The generation layer took the capital (dated, 2024–2026)

| claim | source URL | source date | confidence |
|---|---|---|---|
| Lovable raised a $200M Series A at a $1.8B valuation, led by Accel, ~8 months after launch | https://techcrunch.com/2025/07/17/lovable-becomes-a-unicorn-with-200m-series-a-just-8-months-after-launch/ | 2025-07-17 | high |
| Lovable ARR reached $100M (Jul 2025) then $200M (Nov 2025), doubling in four months | https://techcrunch.com/2025/11/19/as-lovable-hits-200m-arr-its-ceo-credits-staying-in-europe-for-its-success/ | 2025-11-19 | high |
| Lovable had raised >$225M total as of Nov 2025 | same TechCrunch piece | 2025-11-19 | high |
| Lovable raised $330M at a $6.6B valuation in Dec 2025 (Menlo Ventures lead, CapitalG co-lead) | https://techcrunch.com/2026/08/12/lovable-confirms-new-13-3b-valuation-raises-another-400m/ (retrospective) | 2026-08-12 | med |
| Lovable raised $400M Series C at **$13.3B**, led by Menlo Ventures, co-led by EQT's Scaleup Europe Fund; new investors incl. Tencent, Balderton, Kaszek; returners incl. Accel, CapitalG, HubSpot Ventures, Salesforce Ventures | https://lovable.dev/blog/series-c | 2026-08-12 | high |
| Lovable: >60M projects created since Nov 2024; apps built on it see >900M visits/month; employees at ~2/3 of the Fortune 500; ~450 headcount target for 2026 | https://lovable.dev/blog/series-c | 2026-08-12 | high |
| Lovable's stated use of funds: make the platform "the best place to build **and run** your business"; "keep strengthening **security, reliability, permissions, and governance**"; train the system on outcome data; hire ~450 in ML/product/infra/security | https://lovable.dev/blog/series-c | 2026-08-12 | high |
| Replit raised $400M led by Georgian (a16z, Coatue, QIA, 1789 participating) at a **$9B** valuation, up from $3B six months earlier | https://replit.com/news/funding-announcement | 2026-03 (week of) | high |
| Replit declined to state revenue but said it is "on track" for $1B ARR by end-2026; >500k professional users; Zillow ~600 seats and >7,000 apps; customers incl. Databricks, PayPal, Adobe | https://replit.com/news/funding-announcement | 2026-03 (week of) | high |
| Replit's stated use of funds: international expansion (Asia, Middle East) and go-to-market headcount | https://replit.com/news/funding-announcement | 2026-03 (week of) | high |
| Replit's prior mark: $3B valuation (Jul 2025) | https://www.forbes.com/sites/iainmartin/2025/07/30/vibe-coding-tool-replit-doubles-in-valuation-to-3-billion/ | 2025-07-30 | high |
| Vercel closed a **$300M Series F at a $9.3B** post-money valuation, co-led by Accel and GIC, plus a ~$300M secondary tender | https://vercel.com/blog/series-f | 2025-09-30 | high |
| Vercel's stated use: build the "AI Cloud" — AI SDK (>3.2M weekly downloads, up from 446k in a year), AI Gateway, Sandboxes, Vercel Agent, v0 mobile; Next.js downloaded >500M times in 12 months | https://vercel.com/blog/series-f | 2025-09-30 | high |
| Vercel's previous round: $250M Series E at $3.25B (May 2025) | https://valueaddvc.com/pulse/company/vercel | n.d. (aggregator) | low |
| Bolt/StackBlitz raised a **$105.5M Series B at ~$700M** post-money (Jan 2025), led by Emergence Capital and GV; total raised $135M; ~$40M ARR within ~5 months of the Oct 2024 launch | https://sacra.com/c/bolt-new/ and https://quantlogix.ai/private-company/bolt-new | n.d. (aggregators) | low |
| No Bolt/StackBlitz priced round found after Jan 2025 through Nov 2026 | negative finding across the above profiles | 2026-11-20 | low (absence of evidence) |
| Wix acquired Base44 for **~$80M initial consideration** plus earn-outs paid through 2029, with ~$25M retention bonuses in 2025; announced 2025-06-18 | https://www.wix.com/press-room/home/post/wix-further-expands-into-vibe-coding-with-acquisition-of-base44-a-hyper-growth-startup-that-simplif | 2025-06-18 | high |
| Base44 came with B2B references (eToro, SimilarWeb) and keeps operating as a distinct product | same Wix release | 2025-06-18 | high |

### F2. What the money is buying, and what multiple it implies

| claim | source URL | source date | confidence |
|---|---|---|---|
| Lovable ~66x on last disclosed ARR ($13.3B ÷ $200M, Nov 2025 ARR — ARR has likely grown since) | derived from lovable.dev/blog/series-c + TechCrunch 2025-11-19 | 2026-11-20 | med (derived) |
| Lovable ~33x at the Dec 2025 $6.6B mark on the same $200M ARR | derived (same sources) | 2026-11-20 | med (derived) |
| Replit ~9x if it hits the $1B ARR target, ~18x on a reported ~$500M base | https://replit.com/news/funding-announcement + https://www.tryspecter.com/revenue-valuation/replit (estimator) | 2026-03 / 2026-11 | low |
| Vercel ~46x on an estimated ~$200M ARR (May 2025) | https://www.growthhunt.ai/blog/how-vercel-grew-to-9b-valuation | n.d. (aggregator) | low |
| Bolt ~17.5x at $700M on ~$40M ARR | derived from sacra.com/c/bolt-new | n.d. | low |
| Common pattern: rounds are raised against *growth rate and logo count*, with revenue disclosed only when it is a record; no player published gross margin, churn or net revenue retention | observation across the four primary releases above | 2026-11-20 | med |

### F3. The content/CMS layer was re-priced, not re-rated

| claim | source URL | source date | confidence |
|---|---|---|---|
| Salesforce signed a definitive agreement to acquire **Contentful** (4,800+ brands) to build a native content layer into Headless 360 / Agentforce | https://www.salesforce.com/news/stories/salesforce-signs-definitive-agreement-to-acquire-contentful/ | 2026-06-01 | high |
| Salesforce closed the Contentful acquisition ~2026-09-01; its quarterly filing puts the price at **~$1.5B cash** | https://www.usagepricing.com/blueprint/activity/contentful-2026-09-01-salesforce-acquisition-closes | 2026-09 | med (secondary reading of filing) |
| Reported price range was **$1.0–1.5B**, against a **$3B** valuation in 2021 — a ~50–58% markdown | https://www.theinformation.com/briefings/salesforce-acquires-contentful-latest-move-boost-ai and https://dealroom.co/resources/contentful-salesforce-acquisition/ | 2026-06 | med |
| Contentful's own framing of the deal ("a new chapter") confirms the acquisition, not the price | https://www.contentful.com/blog/a-new-chapter-for-contentful/ | 2026-06 | high |
| Sanity has raised ~$171M across 5 rounds and stated after its Series C that it was "fully capitalized" with no plans to raise again | https://tracxn.com/d/companies/sanity/__GSuUdAsnJ0LRhSnfqXCsMLdKEj7F1FtqP_2QbgzG1qo and https://focusreactive.com/blog/sanity-cms-statistics-in-2026-the-ultimate-report/ | 2026 | low |
| Strapi has raised ~$47–49M and shows no new round in the window | https://pitchbook.com/profiles/company/174457-63 | 2026 | low |
| Storyblok, Builder.io, Directus and Payload: **no verified 2024–2026 priced round found in this pass** | — (searched; nothing primary surfaced) | 2026-11-20 | low (negative) |

### F4. The no-code / internal-tool generation incumbents stalled

| claim | source URL | source date | confidence |
|---|---|---|---|
| Bubble's co-CEOs announced layoffs on **2026-11-17**, no number disclosed; framing: "smaller teams that own a problem from start to finish", AI built into every team, "controlling costs across all our operating expenses" | https://mean.ceo/tpost/bubble-layoffs (quoting the LinkedIn posts) and https://www.linkedin.com/posts/straschnov_today-was-a-difficult-day-at-bubble-we-said-activity-7528533811576557568--1kW | 2026-11-17 | med |
| Bubble's last major raise was ~$100M (2021 vintage); nothing priced since | https://mean.ceo/tpost/bubble-layoffs | 2026-11-17 | low |
| Webflow: estimated ~$212.5M revenue, ~$4B valuation, ~5.2k employees (Oct 2026), no new priced round | https://ai.lounge.ai/arr/webflow | 2026-10 | low |
| Retool: no new priced round in the window; a Snowflake acquisition is *rumoured*, unconfirmed | https://ttlab.hopto.org/blog/culture/2026-05-16-no-code-app-builders-2026-bubble-glide-webflow-softr-adalo-toddle-flutterflow-retool-budibase-deep-dive?lang=en | 2026-05-16 | low |
| Framer: ~$127M raised across rounds, latest a ~$100M Series D in Aug 2025; ~$50M ARR (2025) | https://fundediq.co/framer-framer-com-funding/ and https://getleadwave.io/dossier/framer | 2026-11 | low |
| Softr: ~$15.7M raised, last round a Series A in Jan 2022 — nothing since | https://fundediq.co/softr-softr-io-funding/ | 2026-11 | low |
| Microsoft retires Power Apps **App Builder** and `vibe.powerapps.com` on 2026-11-30; new app creation ends mid-Oct 2026, makers must migrate to Copilot Studio/Cowork | https://windowsreport.com/microsoft-retires-two-power-apps-tools-as-copilot-takes-over/ | 2026-11 | med |
| The retirement is a signal that a hyperscaler's own "vibe build" surface did not survive contact with its platform roadmap | analysis of the above | 2026-11-20 | low (interpretation) |

### F5. Commerce and white-label: no capital event, revenue-attached instead

| claim | source URL | source date | confidence |
|---|---|---|---|
| commercetools: $291M raised, last known valuation $1.9B (2021), latest round $140M (Sep 2021) — **no new round in the window** | https://tracxn.com/d/companies/commercetools/__SERzGLenrD_-P3K0nS0vAVQX03saOoUNU1eZaodWMLs | 2026 | low |
| commercetools topped **$75B annualized GMV** (Nov 2025) and shipped AI Hub / agentic-commerce products in 2026 — growth without new equity | https://commercetools.com/press-releases/commercetools-tops-75b-in-annualized-gmv and https://docs.commercetools.com/api/releases/2026-07-30-ai-hub-is-generally-available | 2025-11-11 / 2026-07-30 | high |
| Tracxn's claim that commercetools "is an acquired company" contradicts PitchBook (only Frontastic, 2021-11-19) and its own 2026 releases — treat as a data error | https://pitchbook.com/profiles/company/56729-62 | 2026 | med |
| Medusa and Saleor compete as open-source, self-hosted commerce engines against commercetools' enterprise SaaS — i.e. the segment's price pressure is OSS, not VC | https://gmi.software/blog/medusa-vs-commercetools-saleor-b2b | 2026 | low |
| Duda: ~$100M raised over 3 rounds, nothing in the window | https://tracxn.com/d/companies/duda/__TmsWWkryELKkTps35f1V7Mr0bI0uZLW3glu6rrFWK2w | 2026 | low |
| Vendasta: ~$143M raised (Series D), nothing in the window | https://tracxn.com/d/companies/vendasta/__Y43B7As80xp4SklLvXu1X2BSq59HrgzIh5HU2Vbvyh0 | 2026 | low |

### F6. Failure side — verified collapses, incidents, and one fabricated list

| claim | source URL | source date | confidence |
|---|---|---|---|
| Builder.ai entered insolvency in **May 2025** after a revenue restatement and lender default; had raised **>$450M**; backed by Microsoft and Qatar Investment Authority; valued at ~$1.3B at its peak | https://techcrunch.com/2025/05/20/once-worth-over-1b-microsoft-backed-builder-ai-is-running-out-of-money/ | 2025-05-20 | high |
| Reported restatement scale: 2023 revenue cut from ~$180M to ~$45M; 2024 forecast cut from ~$220M to ~$55M — i.e. roughly a quarter of prior figures | https://news.outsourceaccelerator.com/microsoft-builder-ai-collapses/ | 2025 | med (secondary) |
| Creditors named in filings include Amazon, Microsoft and Quinn Emanuel | https://www.mobileworldlive.com/ai-cloud/builder-ai-files-for-bankruptcy-following-sales-scandal/ | 2025-05 | med |
| Entity-level outcomes differ: Engineer.ai Corp filed Chapter 7 in Delaware; Engineer.ai Global Ltd went into compulsory liquidation in the UK | https://www.cloudspress.com/once-worth-over-1b-microsoft-backed-builder-ai-is-running-out-of-money-what-happened-next/ | 2025-2026 | low |
| Builder.ai's collapse is a **delivery/revenue-integrity** failure (human delivery behind an "AI" front, inflated bookings), not a model-quality failure | https://flatlogic.com/blog/builder-ai-collapse-startup-red-flags-and-how-to-avoid-them/ | 2026 | low (analysis) |
| **CVE-2025-48757**: missing/insufficient Supabase row-level security in Lovable-generated apps; a researcher scanning 1,645 live projects found 170+ (~1 in 10) exposing user data; CVSS 9.3 | https://www.superblocks.com/blog/lovable-vulnerabilities and https://dev.to/trustboost/98-of-vibe-coded-apps-have-a-security-flaw-i-scanned-my-own-first-then-built-a-free-tool-to-1nn5 | 2025-2026 | med (widely reported, no primary advisory read) |
| Lovable spent April 2026 disputing a BOLA report ("intentional behavior") and was criticised for its handling of the report | https://www.theregister.com/security/2026/04/21/lovable-denies-data-leak-cites-intentional-behavior/5226233 | 2026-04-21 | med |
| A Nov 2026 study claims 7,403 Lovable apps exposed emails — magnitude disputed, single vendor source | https://www.guardlayer.io/blog/lovable-rls-vulnerability-cve-2025-48757 | 2026-11 | low |
| Cross-platform pattern: disabled RLS, hardcoded secrets, missing webhook verification, injection — same classes on Bolt, Replit, Base44 | https://thenextweb.com/news/lovable-vibe-coding-security-crisis-exposed | 2026 | low |
| ~Half of the 60+ AI app builders launched in 2025 had pivoted, been acqui-hired or shut down by April 2026; >$800M of VC went into tools that subsequently failed (vendor analysis; names in that list are explicitly **composites**) | https://www.taskade.com/blog/vibe-coding-graveyard | 2026-04-26 | low |
| No named, verified vibe-coding shutdown of a funded player other than Builder.ai surfaced in this pass (Bubble's is a reduction, not a shutdown; Microsoft's is a product retirement) | — (searched) | 2026-11-20 | low (negative) |

### F7. Control-plane comparables: governance gets funded, and gets bought

| claim | source URL | source date | confidence |
|---|---|---|---|
| OpenAI acquired **Statsig** (feature flags, experimentation) for **$1.1B**; CEO Vijaye Raji became CTO of Applications | https://openai.com/index/vijaye-raji-to-become-cto-of-applications-with-acquisition-of-statsig/ and https://www.cnbc.com/2025/09/02/openai-buys-statsig-for-1point1-billion-hires-ceo-as-applications-exec.html | 2025-09-02 | high |
| **Braintrust** (AI evals/observability) raised **$80M Series B at $800M** post-money, led by ICONIQ, total ~$121M | https://www.braintrust.dev/blog/announcing-series-b and https://www.axios.com/pro/enterprise-software-deals/2026/02/17/ai-observability-braintrust-80-million-800-million | 2026-02-17 | high |
| **Vanta** (compliance/trust evidence) raised **$150M Series D at $4.15B** (Jul 2025), total ~$504M; ARR reported ~$300M | https://www.vanta.com/resources/vanta-announces-series-d and https://www.securityweek.com/grc-firm-vanta-raises-150-million-at-4-15-billion-valuation/ | 2025-07 | high (round) / low (ARR) |
| **LaunchDarkly** (feature management/release control): $200M Series D at **$3B** (Aug 2021, Lead Edge), ~$330M total; **~$200M ARR by Aug 2026**; two acquisitions (Highlight, Houseware); IPO rumoured, not filed | https://sacra.com/c/launchdarkly/ and https://www.vcbeast.com/companies/launchdarkly and https://www.thecompanycheck.com/company/b/launchdarkly/97a7oeb5rudng6jm9 | 2021-08 / 2026 | med |
| LaunchDarkly acquired **Highlight** (session monitoring) to build "Guarded Releases" — release control expanding into observability | https://launchdarkly.com/blog/welcome-highlight-to-launchdarkly/ | 2025 | high |
| Datadog approached LaunchDarkly about an acquisition before buying Eppo instead (reported, unconfirmed by either company) | https://www.upstartsmedia.com/p/upstarts-visits-silicon-valley | 2026 | low |
| Drata (compliance automation) remains private at a 2022-era mark; no 2024–2026 round verified in this pass | https://www.easyaudit.ai/blog/drata-vs-vanta | 2025 | low |
| Control-plane marks sit at roughly **14–15x ARR** (Vanta ~$4.15B/~$300M; LaunchDarkly $3B/~$200M) versus **33–66x** for generation (Lovable) | derived from the rows above | 2026-11-20 | med (derived) |

### F8. Where capital actually concentrates

| segment | capital in window (2024-11 → 2026-11) | direction of mark | strategic buyer interest | evidence |
|---|---|---|---|---|
| AI app generation (non-dev) | ~$1.3B across Lovable ($200M+$330M+$400M) | ↑↑ ($1.8B→$6.6B→$13.3B in 13 months) | model vendors building their own; no acquirer yet | lovable.dev/blog/series-c |
| AI app generation (dev-adjacent / runtime) | ~$700M (Replit $400M, Vercel $300M) | ↑ ($3B→$9B; $3.25B→$9.3B) | hyperscalers/sovereigns as investors, not buyers | replit.com/news/funding-announcement; vercel.com/blog/series-f |
| Browser-native builder | $105.5M (Bolt, Jan 2025) | flat since | none observed | sacra.com/c/bolt-new |
| Content/CMS | exit, not a round: ~$1.25–1.5B for Contentful | ↓↓ (~-50% vs 2021) | Salesforce (strategic absorbing the layer) | salesforce.com press release; dealroom.co |
| No-code app builders | zero new priced rounds; layoffs at Bubble | ↓ (down rounds unpriced) | none observed; Microsoft retires its own surface | mean.ceo; windowsreport.com |
| Commerce/white-label | zero new rounds; OSS pressure | flat | none observed | commercetools $75B GMV release |
| Control plane (flags, evals, compliance) | $1.1B acquisition + $150M + $80M | ↑ steady, 14x ARR territory | OpenAI (Statsig), Datadog (Eppo, approached LaunchDarkly) | openai.com; vanta.com; braintrust.dev |

---

## Player / project table

Price entry points are deliberately not invented here; where a figure is not verified in this pass it says so.
Pricing mechanics are Track T7's assignment.

| name | what it is | buyer | price entry point | strength | limit | source |
|---|---|---|---|---|---|---|
| Lovable | prompt→full-stack app + hosting; Swedish; $13.3B | non-technical founders, ops/marketing teams inside F500 | not verified (usage-credit subscription model) | distribution (60M projects, 2/3 of F500 employees), brand, model-agnostic stack | security reputation (CVE-2025-48757 class), valuation needs ARR to keep compounding | https://lovable.dev/blog/series-c |
| Replit | agentic app creation + deploy; $9B | non-engineers in enterprises (Zillow, Databricks, PayPal) | not verified | enterprise seat expansion, "Agent 4" canvas, 500k pro users | margin structure (GPU-heavy), competition from Claude Code/Cursor | https://replit.com/news/funding-announcement |
| Vercel / v0 | AI Cloud + Next.js + v0 generation; $9.3B | developers, platform teams, AI-native startups | not verified | runtime + framework gravity (500M Next.js downloads/yr) | is a *host*, not a governance layer; v0 is one product among many | https://vercel.com/blog/series-f |
| Bolt / StackBlitz | browser-native app builder (WebContainers) | developers, prototypers | not verified | deep technical differentiation (in-browser runtime) | flat since Jan 2025; ~$40M ARR vs competitors at $200M+ | https://sacra.com/c/bolt-new/ |
| Wix + Base44 | site builder acquiring a vibe-coding startup | SMB, agencies, pro creators | ~$80M acquisition + earnouts, not a product price | distribution at SMB scale; Base44 kept distinct | Base44 bought for growth, not technology moat; earn-outs through 2029 | https://www.wix.com/press-room/home/post/wix-further-expands-into-vibe-coding-with-acquisition-of-base44-a-hyper-growth-startup-that-simplif |
| Bubble | visual full-stack no-code app builder | non-technical founders, SMB | not verified | largest legacy no-code installed base; real app complexity | Nov 2026 layoffs; no new capital; AI-era positioning unclear | https://mean.ceo/tpost/bubble-layoffs |
| Softr | no-code client portals/apps on Airtable/Supabase | SMB, agencies | not verified | cheap, fast, portal-shaped | ~$15.7M total raised, nothing since Jan 2022; thin moat | https://fundediq.co/softr-softr-io-funding/ |
| Retool | internal-tools builder | ops/eng teams in mid-market & enterprise | not verified | enterprise internal-tool standard; data-source breadth | no new round in window; rumoured acquisition target (unconfirmed) | https://ttlab.hopto.org/blog/culture/2026-05-16-no-code-app-builders-2026-bubble-glide-webflow-softr-adalo-toddle-flutterflow-retool-budibase-deep-dive?lang=en |
| Webflow | visual web + CMS for marketing sites | marketing teams, agencies, designers | not verified | designer mindshare, 3.5M+ users, enterprise CMS | ~$4B 2022-era mark on ~$212M revenue; AI generation commoditises page-building | https://ai.lounge.ai/arr/webflow |
| Framer | design-first website builder | designers, startup marketing | not verified | designer love, fast publishing | ~$50M ARR; small relative to capital raised; site-shaped not app-shaped | https://getleadwave.io/dossier/framer |
| Sanity | structured content platform (Content Lake + Studio) | product/content teams, enterprise | not verified | content modelling depth, real-time, developer respect | "fully capitalized" = no growth capital; content layer being absorbed by strategics | https://focusreactive.com/blog/sanity-cms-statistics-in-2026-the-ultimate-report/ |
| Contentful | enterprise headless CMS | enterprise marketing/IT | acquired (~$1.25–1.5B) | 4,800+ brands; now Salesforce's content layer | exited at ~half its 2021 mark; independent roadmap over | https://www.salesforce.com/news/stories/salesforce-signs-definitive-agreement-to-acquire-contentful/ |
| Storyblok | headless CMS with visual editor | mid-market marketing/dev | not verified | editor UX, component approach | no verified 2024–2026 round; squeezed by Contentful exit and Sanity | — (no verified source this pass) |
| Builder.io | visual development / headless frontend | marketing + dev hybrid teams | not verified | design-to-code positioning | no verified 2024–2026 round; category absorbed by AI generation | — (no verified source this pass) |
| Strapi | open-source headless CMS | developers, self-hosters | free OSS + cloud tiers | OSS distribution, self-host control | ~$47–49M raised; monetisation of OSS remains the constraint | https://pitchbook.com/profiles/company/174457-63 |
| Directus | open-source data platform / CMS | developers, agencies | free OSS + cloud | SQL-first, self-host | no verified round in window; small commercial surface | — (no verified source this pass) |
| Payload | open-source CMS/app framework (Next.js-native) | developers, agencies | free OSS + cloud | code-first, TypeScript-native | no verified round in window; monetisation unproven at scale | — (no verified source this pass) |
| Medusa | open-source commerce engine (Node/TS) | developers, DTC brands, agencies | free OSS + cloud | code ownership, composable, B2B-capable | competes on price with hosted platforms; capital-thin vs enterprise SaaS | https://gmi.software/blog/medusa-vs-commercetools-saleor-b2b |
| Saleor | open-source GraphQL commerce | developers, mid-market retail | free OSS + cloud | GraphQL API, Python ecosystem | capital-thin; enterprise sales motion expensive | https://gmi.software/blog/medusa-vs-commercetools-saleor-b2b |
| commercetools | enterprise MACH commerce | large retail (JD Sports, Nespresso) | enterprise licence (not verified) | $75B annualized GMV; agentic-commerce products | $1.9B 2021 mark with no new round; OSS pressure from below | https://commercetools.com/press-releases/commercetools-tops-75b-in-annualized-gmv |
| Duda | white-label website builder for agencies/hosts | agencies, hosting resellers | not verified | white-label + reseller economics; multi-tenant DNA | ~$100M raised total, no new capital; AI generation erodes site-builder value | https://tracxn.com/d/companies/duda/__TmsWWkryELKkTps35f1V7Mr0bI0uZLW3glu6rrFWK2w |
| Vendasta | white-label SMB marketing/sales platform | agencies, telcos, media resellers | not verified | reseller distribution, SMB bundling | ~$143M raised, no new round; consolidating category | https://tracxn.com/d/companies/vendasta/__Y43B7As80xp4SklLvXu1X2BSq59HrgzIh5HU2Vbvyh0 |

---

## So what for market entry

1. **Generation is a closed capital race; do not enter it as a product.** $2.4B+ of equity in 18 months sits behind four
   logos at 33–66x marks. A wedge that requires out-generating Lovable/Replit/Vercel dies on model access and
   on CAC, not on features. Our spec layer and release control are *ingredients*, not the entry.
2. **Sell control of generated output to the buyer who has already been burned.** The demand generator is documented:
   ~1 in 10 scanned Lovable apps leaked data through missing row-level security (CVE-2025-48757), and the vendor's
   April 2026 handling of a BOLA report was a public-relations failure. The buyer is not "someone who wants an app";
   it is the **platform/security owner who must now permit 200 internal apps built by non-engineers** — Zillow-style
   seat counts, not founder-style accounts.
3. **Use the control-plane multiple as the financing story, not the generation multiple.** Statsig exited at $1.1B,
   Braintrust raised $80M at $800M, Vanta is $4.15B at ~14x ARR, LaunchDarkly holds $3B with ~$200M ARR and buys
   adjacents (Highlight). That is a fundable, acquirable band — 12–18x, not 60x. It also tells you the exit: control
   planes get *bought by the runtime* (OpenAI/Statsig, Datadog/near-LaunchDarkly), so build to be the layer a runtime
   cannot ship itself.
4. **Content and commerce are not wedges — they are distribution.** Contentful exited at roughly half its 2021 mark;
   commercetools grows GMV with no new equity; Sanity calls itself fully capitalised. Being "the CMS with AI" or "the
   commerce engine with AI" means inheriting a deflating multiple. These segments are *channels* for a governance
   layer, not the product.
5. **Orphaned-platform migration is an under-priced wedge.** Bubble cut staff on 2026-11-17 and Microsoft retires
   Power Apps App Builder on 2026-11-30, stranding an installed base of business-critical no-code apps. "Bring your
   orphaned apps somewhere with permissions, releases and an audit trail" is a concrete, dated, urgent offer — and
   Lovable itself shipping "abandoned app clean-up" confirms the pain is real and unsolved by generation.
6. **What this kills:** any pitch of the form "generate an app on our defaults" as the *market entry*; any pricing
   anchored to per-seat builder plans (the incumbents' models are being repriced by AI credits); and any plan that
   assumes an acquirer will pay a growth multiple for a CMS-shaped asset.

---

## Unverified / assumption

- Bolt/StackBlitz's current ARR and valuation (last credible point: ~$40M ARR, ~$700M, Jan 2025). Its absence of a
  follow-on round may reflect profitability or a stalled process — **unknown**, do not assert either.
- Vercel's ARR (~$200M) is an aggregator estimate; the $9.3B mark implies ~46x *if* correct.
- Lovable's ARR as of the Aug 2026 round is undisclosed; all multiples here use the Nov 2025 $200M figure and are
  therefore **upper bounds**.
- Retool's rumoured Snowflake acquisition, LaunchDarkly's rumoured IPO and Datadog's approach are reports/rumours,
  not confirmed events.
- Drata's current valuation/ARR — not verified this pass.
- Storyblok, Builder.io, Directus, Payload, Medusa, Saleor: no funding data verified; rows assert product shape only.
- The claim that ~half of 2025's 60+ AI app builders are dead is a single vendor's estimate over a **composite** list;
  treat as directional, never as a count to quote.
- Nothing here establishes gross margin, churn or NRR for any player. Category economics remain opaque.

## Open questions

1. What is Lovable's ARR at the $13.3B mark — and does it support the round, or is the round the story? (Watch for a
   disclosed ARR at the next Milestone; the 8-in-10-builders-monetise survey claim is not revenue.)
2. Do the generation leaders' enterprise seats convert into *platform* spend, or do they cap at prosumer subscriptions
   once IT takes over? Replit's Zillow deployment is the test case to watch.
3. Who buys the control plane for generated software — the runtime (Vercel/Cloudflare), the model vendor (OpenAI
   already bought Statsig), or a GRC incumbent (Vanta/Drata) moving down-stack? That answer sets our exit.
4. What did Bubble's Nov 2026 layoffs actually cost in headcount, and what is its current ARR? A distressed incumbent
   with paying customers is a channel, not just a cautionary tale.
5. After Salesforce/Contentful, does a second strategic (Adobe, HubSpot, Shopify) buy the next CMS — and at what
   discount? That price is the ceiling for any content-adjacent wedge.
6. Is there any funded player whose *product* is release gating / permissions / evidence for AI-built apps? None was
   found in this pass; the absence may be the opportunity or may be the verdict.
7. What is the real incidence of the CVE-2025-48757 class across Bolt, Replit and Base44 — one rigorous independent
   study, or only vendor-published scans?
8. Does Microsoft's retirement of App Builder signal that hyperscalers will *not* own the build surface, leaving it to
   Lovable/Replit plus a governance layer — or that they will own it through Copilot Studio instead?

## Source list

Primary (company blog / press release / filing-adjacent):
1. https://lovable.dev/blog/series-c — 2026-08-12
2. https://replit.com/news/funding-announcement (Forbes-syndicated announcement) — 2026-03
3. https://vercel.com/blog/series-f — 2025-09-30
4. https://www.wix.com/press-room/home/post/wix-further-expands-into-vibe-coding-with-acquisition-of-base44-a-hyper-growth-startup-that-simplif — 2025-06-18
5. https://www.salesforce.com/news/stories/salesforce-signs-definitive-agreement-to-acquire-contentful/ — 2026-06-01
6. https://www.contentful.com/blog/a-new-chapter-for-contentful/ — 2026-06
7. https://commercetools.com/press-releases/commercetools-tops-75b-in-annualized-gmv — 2025-11-11
8. https://docs.commercetools.com/api/releases/2026-07-30-ai-hub-is-generally-available — 2026-07-30
9. https://openai.com/index/vijaye-raji-to-become-cto-of-applications-with-acquisition-of-statsig/ — 2025-09-02
10. https://www.braintrust.dev/blog/announcing-series-b — 2026-02
11. https://www.vanta.com/resources/vanta-announces-series-d — 2025-07
12. https://launchdarkly.com/blog/welcome-highlight-to-launchdarkly/ — 2025
13. https://www.linkedin.com/posts/straschnov_today-was-a-difficult-day-at-bubble-we-said-activity-7528533811576557568--1kW — 2026-11-17

Journalism / reporting:
14. https://techcrunch.com/2025/07/17/lovable-becomes-a-unicorn-with-200m-series-a-just-8-months-after-launch/ — 2025-07-17
15. https://techcrunch.com/2025/11/19/as-lovable-hits-200m-arr-its-ceo-credits-staying-in-europe-for-its-success/ — 2025-11-19
16. https://techcrunch.com/2026/08/12/lovable-confirms-new-13-3b-valuation-raises-another-400m/ — 2026-08-12
17. https://techcrunch.com/2025/05/20/once-worth-over-1b-microsoft-backed-builder-ai-is-running-out-of-money/ — 2025-05-20
18. https://www.cnbc.com/2025/09/02/openai-buys-statsig-for-1point1-billion-hires-ceo-as-applications-exec.html — 2025-09-02
19. https://www.axios.com/pro/enterprise-software-deals/2026/02/17/ai-observability-braintrust-80-million-800-million — 2026-02-17
20. https://www.securityweek.com/grc-firm-vanta-raises-150-million-at-4-15-billion-valuation/ — 2025-07
21. https://www.theinformation.com/briefings/salesforce-acquires-contentful-latest-move-boost-ai — 2026-06 (paywalled)
22. https://www.reuters.com/business/ai-coding-startup-vercel-raises-300-million-valued-93-billion-2025-09-30/ — 2025-09-30
23. https://www.forbes.com/sites/iainmartin/2025/07/30/vibe-coding-tool-replit-doubles-in-valuation-to-3-billion/ — 2025-07-30
24. https://www.theregister.com/security/2026/04/21/lovable-denies-data-leak-cites-intentional-behavior/5226233 — 2026-04-21
25. https://www.mobileworldlive.com/ai-cloud/builder-ai-files-for-bankruptcy-following-sales-scandal/ — 2025-05
26. https://windowsreport.com/microsoft-retires-two-power-apps-tools-as-copilot-takes-over/ — 2026-11

Aggregators and vendor analyses (low confidence, used only where marked):
27. https://sacra.com/c/bolt-new/ — n.d.
28. https://tracxn.com/d/companies/commercetools/__SERzGLenrD_-P3K0nS0vAVQX03saOoUNU1eZaodWMLs — 2026
29. https://tracxn.com/d/companies/sanity/__GSuUdAsnJ0LRhSnfqXCsMLdKEj7F1FtqP_2QbgzG1qo — 2026
30. https://tracxn.com/d/companies/duda/__TmsWWkryELKkTps35f1V7Mr0bI0uZLW3glu6rrFWK2w — 2026
31. https://tracxn.com/d/companies/vendasta/__Y43B7As80xp4SklLvXu1X2BSq59HrgzIh5HU2Vbvyh0 — 2026
32. https://pitchbook.com/profiles/company/174457-63 (Strapi) and /56729-62 (commercetools) — 2026
33. https://dealroom.co/resources/contentful-salesforce-acquisition/ — 2026-06
34. https://mean.ceo/tpost/bubble-layoffs — 2026-11-17
35. https://ai.lounge.ai/arr/webflow — 2026-10
36. https://getleadwave.io/dossier/framer — 2026-11
37. https://fundediq.co/softr-softr-io-funding/ — 2026-11
38. https://www.taskade.com/blog/vibe-coding-graveyard — 2026-04-26 (composite names — do not cite as fact)
39. https://www.superblocks.com/blog/lovable-vulnerabilities — 2026
40. https://www.guardlayer.io/blog/lovable-rls-vulnerability-cve-2025-48757 — 2026-11
41. https://thenextweb.com/news/lovable-vibe-coding-security-crisis-exposed — 2026
42. https://www.upstartsmedia.com/p/upstarts-visits-silicon-valley — 2026
