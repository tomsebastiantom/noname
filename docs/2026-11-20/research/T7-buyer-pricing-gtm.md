# Track T7 — Buyers, pricing, sizing and go-to-market motions

**Date:** 2026-11-20 · **Status:** prices now verified against primary pages · **Owner:** agent-14

**Verification pass 2 (2026-11-20): harness fetch engines still down; verified via an alternate DNS+HTTPS path —
19 claims verified against primary price pages, 10 previously-empty rows replaced, 7 still unverified.**

> **Method note (so the next reader can reproduce or repair this).** `web_search`, `read_page` and `x_search` still fail in
> this session: the modsearch bridge routes to `firecrawl` keyless, which returns HTTP 429 with `retry_after_seconds≈86000`
> (~24h), and its `local` fallback dies at `getaddrinfo ENOTFOUND` because system DNS is broken. `web_fetch` still fails with
> *"multiple usable web providers are registered (deepseek-fetch-api, http); configure one explicitly"*.
> **What does work:** raw TCP egress is fine and public DNS answers (`Resolve-DnsName <host> -Server 1.1.1.1`), so every page
> below was fetched with `curl --resolve <host>:443:<ip>` and stripped of markup before reading. That is a *substitute* for
> the broken tool, not the tool. If the bridge is repaired, re-run the same URL list — prices move quarterly.
>
> **Two pricing caveats that survive into every table.** (1) Several vendors geo-locate by IP: Squarespace and Shopify
> served **CA$** to this session and Wix Studio served GST-inclusive figures, so those rows are *not* US list prices and I
> have not converted them. (2) Kinsta's page was mid-Black-Friday-promo, so its $35/$170 figures are discounted entry
> points, not steady-state list. Both facts are marked in-row rather than buried here.

---

## 60-second summary

- **The verified price ladder destroys our `$99` entry tier.** Webflow sells a full site plan at **$15/mo (Basic)** and
  **$25/mo (Premium)**, billed yearly — i.e. **$180–$300 per site per year**. Our Starter tier at `$99/mo` is **~4× that
  per-site ceiling** and roughly **one tenth** of the verified platform/tenant anchor ($999–$2,500/mo). `$99` occupies the
  one band where neither buyer's budget lives: too expensive to be a site, too cheap to be a platform.
- **The money in this category is at the platform tier, not the site tier.** Webflow's ladder jumps from $25/mo per site to
  **"Team" at $2,500/mo with an annual contract** (plus full seats at **$39/seat/mo**), and Enterprise is quote-only. The
  same shape repeats: Sanity charges **$999/mo per extra dataset**, Retool charges **per builder *and* per internal user**,
  Squarespace's agency program sells **discounts on subscriptions**. Capacity is priced as a platform, not as sites.
- **Per-tenant metering has a real, high-end anchor:** Sanity's **$999/dataset/month** and Webflow's **$2,500/mo platform
  plan** both meter *the unit we would meter* (a tenant/workspace). That is the precedent to price against — not the $15
  site plan.
- **Per-end-customer pricing is real but cheap, and it caps expansion:** Retool prices external users at **$8/mo (51–250),
  $6 (251–500), $4 (500+)** — declining with volume. If we meter a tenant's shoppers, we inherit that decline curve and
  punish the growth we claim to want. This confirms the prior "never per-end-customer" call with a number behind it.
- **Agency margin is 10–25%, and it is public.** Squarespace Circle publishes **10% / 20% / 25%** discounts on new annual
  subscriptions by partner tier (Silver/Gold/Platinum) plus referral commissions; Webflow pays affiliates **50% for 12
  months**. Our list price must still leave the partner 10–25% *and* a rebill margin — a $99 list barely survives that.
- **Market sizing exists and is low-confidence by construction.** Website builders: **$4.7B (2025) → $5.3B (2026) → $15.5B
  (2035), 12.7% CAGR** (Grand View). Headless CMS: **$973.8M (2025) → $1.19B (2026) → $9.16B (2036), 22.6% CAGR** (FMI).
  Low-code: **$58.2B by 2029, 14.1% CAGR** (Gartner, Nov-2025 forecast, read via a vendor blog — low confidence).
  **None of these is our TAM**; the only defensible denominator is a bottom-up count (§F5).
- **PLG arithmetic is now checkable, and it argues against self-serve as the entry motion.** Median free-to-paid conversion
  is **8%** across 200 B2B products (Jan-2026 survey); card-required trials convert **25–35%**, freemium **3–5%**. To win 10
  paying customers self-serve you need ~125 signups (or ~30 with a card wall) — *and* they pay $15–25/mo. That is a real
  funnel; it is not how you get to a $50k ACV.
- **Design partners → paid remains unverified.** No source I could reach measures it, and the sources that exist are vendor
  case studies (survivorship). The 30–50% hypothesis stands as a hypothesis; §F8 keeps it explicitly labelled.
- **Cheapest falsification, unchanged and now cheaper to run:** ten agency conversations asking "what do you pay per client
  site per month today". With Webflow at $15–25/site/mo and Kinsta Agency at $170/mo + $30/site, you can now benchmark the
  answer in the first five minutes instead of taking their word for it.

---

## Findings

### F1. Segment table — who pays, who signs, how long it takes

"Typical annual spend" now has a **sourced per-unit anchor** for each segment (the unit price that segment actually pays
incumbents) plus a **derived band**. The bands are arithmetic over verified unit prices × plausible unit counts; the
assumptions are named in the row and repeated in §Unverified. Treat the unit price as high confidence and the band as medium.

| Segment | Budget owner (who signs) | Verified unit price they pay today | Derived annual platform spend | Buying process | Switching cost | Verdict for infrastructure |
|---|---|---|---|---|---|---|
| **SMB** (1–10 staff, one site) | Owner/founder, personally | **$15–25/site/mo** Webflow Basic/Premium; CA$30–59/mo Squarespace; CA$37/mo Shopify Basic | **$180–$720/yr**, card-paid, 1 unit | Minutes to days; no security review, no MSA | Low technical, high emotional: domain, SEO history, "who rebuilds it" | **Avoid.** Cannot carry edge + LLM + support per $; nobody to buy governance |
| **Mid-market marketing** (50–500 staff) | VP Marketing / Head of Digital, sometimes Procurement | **$39/seat/mo** Webflow full seat; **$2,500/mo** Webflow Team platform; **$20–50/mo** Framer seats; **$15/seat/mo** Sanity | **$6k–$60k/yr** (platform + 5–15 seats + add-ons) | 4–10 weeks: demo, security questionnaire, DPA, MSA | High: integrations, SEO equity, agency contracts, team training | **Possible, crowded.** We'd be feature-compared to DXP incumbents; needs SOC 2 posture we lack |
| **Agencies / studios** (5–100 staff) | Founder or ops/delivery partner | **$15–25/site/mo** list, **10–25%** partner discount (Squarespace Circle); **$170/mo** Kinsta Agency **+$30**/extra site | **$3k–$40k/yr** at 10–50 client sites | 1–3 weeks, card→invoice; wants white-label + client billing | Medium: playbooks and templates, not data | **Best early wedge.** Buys capacity, rebills per site, resells (channel multiplier) |
| **Franchisors / multi-location** (20–5,000 locations) | Franchisor brand ops; franchisees fund via local marketing fees | `no verified figure` — no public per-location list price found on the vendors I could reach | `no verified figure` — per-location band, corporate contract | 3–9 months: RFP, legal, pilot subset, franchisee advisory council | Very high: brand consistency, local SEO, per-location history | **Highest ACV fit, slowest cycle.** Tenant + release-ring + permission model is the right shape; needs a reference |
| **ISVs / internal-tools teams** | Head of Eng / CTO / ops director | **$10–50/mo per builder** + **$5–15/mo per internal user** Retool; **$8→$4/mo per external user** at volume | **$6k–$100k/yr** (builder seats × internal users) | 2–6 weeks: technical eval, security review, SLA | Medium-high: embedded in their product or ops | **Strong second wedge (OEM).** They buy SSO/RBAC/audit, not a site builder. Saturated by Retool-class vendors and "just build it" |
| **Vertical SaaS operators** ("Shopify for X") | Founder/CEO of the vertical | `no verified figure` — closest verified analogue is **$999/mo per dataset** (Sanity) as a per-tenant charge | **$12k–$120k/yr** (platform fee + per-tenant) | 2–8 weeks, founder-to-founder | High once their customers are on it | **Highest willingness to pay per unit of our work**, needs vertical depth (bookings, compliance, payments) we lack |

**Reading the table with numbers attached.** Two segments have a *verified* per-unit price that is at or below our current
`$99` entry tier (SMB, agencies-on-list-price); two have a verified unit price that is *far above* it (mid-market platform
tiers, per-dataset tenants). That is the whole strategic fork in one sentence: **the same product is a $25 line item to an
agency's client and a $999 line item to a platform team, and our current ladder is priced for neither.**

### F2. What the published price pages actually say (verified, 2026-11-20)

All rows read 2026-11-20. "Billed yearly" is the vendor's own framing; where the page served a non-US currency I have kept
the currency rather than converting it.

| Vendor | Plan ladder as published | Billing unit | Source | Confidence |
|---|---|---|---|---|
| **Webflow** | Free "Starter"; **Basic $15/mo**, **Premium $25/mo** (billed yearly); **Team $2,500/mo** (annual contract required); Enterprise quote-only | per site, then per platform | `webflow.com/pricing` | high |
| **Webflow** seats | **Full seat $39/mo/seat** (billed yearly); **Limited seat $15/mo/seat**; 5 full + 5 limited included on Team | per seat | `webflow.com/pricing` | high |
| **Webflow** add-ons | Optimize **$299/mo** (by page views), Analyze **$9/mo**, Localize **$9/mo** / Advanced **$29/mo**; ecommerce Standard **$29/mo**, Plus **$74/mo** | per module / usage tier | `webflow.com/pricing` | high |
| **Webflow** partner economics | Affiliate: **50% back for 12 months** on a new customer's first purchase | revenue share | `webflow.com/partners` | high |
| **Framer** | Free **$0**; **Basic $10/mo**; **Pro $30/mo**; Enterprise custom. Extra **editor $20/mo**, content editor **$10/mo**, locale **$20**, **+$50 per 500k events**, advanced hosting **$200** | per site + per seat + per-locale | `framer.com/pricing` | high |
| **Squarespace** | CA$30 / CA$45 / CA$59 / CA$139 per month (promo CA$21/32/46/109 = 50% off), Basic→Advanced | per site | `squarespace.com/pricing` (**CA$**, geo-localized) | med |
| **Squarespace Circle** (agency) | **Silver 10%**, **Gold 20%**, **Platinum 25%** discount on new annual subscriptions; plus referral commissions and extended trials | partner discount on subscriptions | `squarespace.com/circle` | high |
| **Shopify** | CA$37 Basic / CA$99 Grow / CA$389 Advanced; **Plus from CA$3,400/mo** | per store | `shopify.com/pricing` (**CA$**, geo-localized) | med |
| **Retool** | Free $0; **$10/mo per builder** (Standard), **$50/mo per builder** (Business); **$5 / $15 per internal user**; **external users $8/mo (51–250), $6 (251–500), $4 (500+)**, 0–50 free; **$75 per 5,000 workflow runs** | per builder + per internal user + per external user + per run | `retool.com/pricing` | high |
| **Softr** | Free; **Basic $19/mo**, **Pro $99/mo**, **Business $329/mo**; app users **+$5 / $10 / $20 per month** by tier; extra custom domain **$15/mo** | per workspace + per app user | `softr.io/pricing` | high |
| **Sanity** | Free; **Growth $15/seat/mo**; add-ons **+$799/mo** support, **+$299/mo** quota, **+$999/mo per extra dataset** | per seat + per dataset + usage | `sanity.io/pricing` | high |
| **Vercel** | Hobby **$0**; **Pro $20/mo** including **$20 usage credit**; metered rates e.g. **$0.50 per 1M requests** | per seat + usage | `vercel.com/pricing` | high |
| **Lovable** | Free **$0**; **Pro $25/mo** (100 credits); **Business $50/mo** (100 credits); unlimited users | per workspace + credits | `lovable.dev/pricing` | high |
| **Kinsta** (managed WP) | **Business Single $35/mo**; **Agency from $170/mo**; **additional site +$30/mo** (Black-Friday promo live: 50% off 3 months) | per site, agency tier | `kinsta.com/pricing` | med (promo pricing) |
| **Wix Studio** | Light **$17.77/mo** … Business Elite **$159.77/mo** — *GST-inclusive, geo-localized* | per site | `wix.com/studio/pricing` | low (geo/GST) |
| **Bubble** | `no verified figure` — page returned a 66-character JS shell and a workload-unit table I could not read | per workload unit + seats | `bubble.io/pricing` (unreadable) | — |
| **Contentful / Storyblok / Glide / WP Engine / Yext / DXP suites** | `no verified figure` — HTTP 429, 404, or quote-only in this session | — | see §Open questions | — |

**The three numbers that matter from this table.** $15–25 per site per month is the *retail* price of a professional site.
$39 per seat per month is the price of an editor. $999–$2,500 per month is the price of a *platform/tenant*. Our `$99/mo`
sits between the site and the seat — a band with no buyer.

### F3. Pricing architecture — the meter, now with precedent behind each choice

| Model | Verified precedent | What the precedent proves | Fit for us |
|---|---|---|---|
| **Per-site / per-tenant** | Webflow $15/$25 per site; Framer $10/$30; Squarespace CA$30–139; Kinsta Agency $170/mo + $30/site | Per-site is the *retail* meter and it is cheap; it is a customer-acquisition price, not a platform price | **Primary, but at tenant granularity, not "a website"** |
| **Per-dataset / per-tenant (high end)** | **Sanity $999/mo per extra dataset** | Buyers will pay ~$1k/mo per isolated content boundary — the closest verified analogue to "a tenant with its own permissions and releases" | **The anchor for our per-tenant price** |
| **Platform fee** | **Webflow Team $2,500/mo, annual contract**; Sanity +$799/mo support | A platform-level SKU at four figures/month is normal and sells *without* a site-count story | **Yes — a `$1k–2.5k/mo` platform tier is defensible** |
| **Per-seat (editor)** | Webflow full $39 / limited $15; Framer editor $20, content editor $10; Retool $10–50 per builder; Sanity $15 | Seats are the *collaboration* meter; buyers already expect to pay it and it does not cannibalise tenant pricing | **Secondary; keep limited/contributor seats free to protect expansion** |
| **Per-end-customer** | **Retool external users $8→$6→$4/mo** | Real, common — and *declining with volume*, so it caps revenue exactly where the customer grows | **Avoid for shoppers** (confirmed, no longer just an opinion) |
| **Usage / credits** | Lovable 100 credits at $25 and $50; Vercel $20 credit then metered; Retool $75/5,000 runs; Framer AI credits by tier | Credit metering is standard for AI features and buyers accept it *when an allowance is included* | **Required** — our COGS is generation + eval; bundle an allowance, cap the overage |
| **Vertical/agency discount** | Squarespace Circle 10/20/25%; Webflow affiliate 50%/12mo; Kinsta agency tier | Channel margin is 10–25% and it is published — our list must survive it | **Yes, for channel only** |

**The COGS constraint still decides the shape.** Generation and verification are metered costs in this codebase (eval cost
tiers in [`RFC-EVAL-SERVICE.md`](../../2026-10-24/RFC-EVAL-SERVICE.md), edge cache/KV in [`EDGE.md`](../../2026-10-31/EDGE.md)).
A flat $25/site price with unlimited generation is a margin trap: a $25 site that generates 500 pages is a loss. **Any
per-tenant price must carry an action allowance**, which is exactly why the $999/dataset precedent is the right anchor — it
is a price that already assumes real compute behind it.

### F4. Agency / reseller structures — now verified, not asserted

| Structure | Verified instance | Number | Implication for us |
|---|---|---|---|
| Partner tier discount | Squarespace Circle (Silver/Gold/Platinum) | **10% / 20% / 25%** on new annual subscriptions | List price must clear 25% + agency rebill margin; a $99 list leaves ~$74 to the agency — thin against a $1,500 client retainer |
| Referral / affiliate rev-share | Webflow affiliates | **50% back for 12 months** on first purchase | The cheapest distribution a 1–3 person team can buy; 50% of year one is affordable *if* ACV is platform-sized, unaffordable at $99 |
| Agency tier with bundled capacity | Kinsta Agency | **$170/mo**, **+$30/mo per additional site** | This is the shape agencies already understand: a base fee plus per-site increments — copy it |
| White-label / remove branding | Not separately published on the pages read | `no verified figure` | Still a pricing lever, not a build |
| Volume commitment / prepay | Not published | `no verified figure` | Worth offering privately to the first 5 partners |
| Marketplace rev-share | Webflow templates ecosystem exists but terms not read | `no verified figure` | Irrelevant unless we ship a gallery — see §F6 |

**Design constraint that follows (unchanged, now evidenced).** Price per **client site/tenant**, because that is the unit the
agency rebills — the Kinsta Agency page is the proof that agencies buy a base fee plus per-site increments without
negotiating each one. A per-seat agency price makes the agency hide seats, which caps expansion revenue at exactly the
moment they succeed.

### F5. Market sizing 2025–2026 — methodology first, then numbers at low confidence

| Category | Headline number (as published) | Source | Date | Confidence | Why it is the wrong denominator for us |
|---|---|---|---|---|---|
| **Website builders** | **$4.7B (2025) → $5.3B (2026) → $15.5B (2035)**, CAGR **12.7%** (2026–2035); North America dominant | `grandviewresearch.com/industry-analysis/website-builder-market-report` | page read 2026-11-20, base year 2025 | med (single analyst) | Counts every paid subscription **including hobby/personal**; our buyer is a fraction of it |
| **No-code / low-code** | **$58.2B by 2029**, CAGR **14.1%** (Gartner November-2025 forecast abstract, as reported by vendor blog) | `blog.tooljet.com/gartner-forecast-on-low-code-development-technologies/` → Gartner doc 7146430 | Gartner forecast dated 2025-11; page read 2026-11-20 | **low** (secondary; original paywalled) | Enterprise app platforms with IT mandates and 5-year vendor relationships; not our entry point |
| **Headless CMS** | **$973.8M (2025) → $1,193.9M (2026) → $9,159.4M (2036)**, CAGR **22.6%** | `futuremarketinsights.com/reports/headless-cms-software-market` | page updated 2026-10-29 | med (single analyst, aggressive tail) | Content-only; we also host and release. Closest comparable **and the fastest-growing of the three** |
| **DXP** | `no verified figure` — two GVR slugs returned 404 shells | `grandviewresearch.com/.../digital-experience-platform-market-report` (unreadable) | — | — | Sets vocabulary and ceiling, not the entry price |
| **AI code generation** | `no verified figure` — candidate page 404'd | `grandviewresearch.com/.../ai-code-generation-market-report` (unreadable) | — | — | Measures a tool we must *have*, not a budget line a buyer owns |

**Bottom-up sizing formula (usable today; no analyst report needed):**

1. **Population:** US establishments in NAICS `541511` (custom computer programming) and `541430` (graphic design) from
   Census SUSB / BLS QCEW — public, free, annual.
2. **Filter:** share that build *and host/maintain* client sites (not pure strategy/design).
3. **Attach:** realistic share that would move a platform decision in 12 months — single digits for a new vendor.
4. **ACV:** *our* price × sites per agency — and note the verified market now caps the per-site component at **$15–25
   retail**, so a viable agency ACV must come from the **platform fee**, not the site count.
5. **Sanity check:** compare with the number of agencies a 1–3 person team can physically reach (hundreds, not thousands).
   If the bottom-up TAM needs >1% share to hit a viable ARR, the segment is wrong regardless of the top-down number.

The same method works for franchisors (franchise disclosure documents list location counts) and ISVs (app-directory
listings). **All three inputs are free and citable.** The analyst totals are useful for one thing only: telling you the
headless-CMS-shaped slice of this market is growing ~23%/yr and the website-builder slice is growing ~13%/yr, which is a
mild argument for selling infrastructure rather than sites.

### F6. GTM motions — mechanism, evidence, fit

| Motion | Who it works for | Unit-economics shape | Verified evidence available | Fit for infrastructure |
|---|---|---|---|---|
| **PLG self-serve** | Solo devs, small teams, bottom-up in larger orgs | Free → card → expansion; needs large funnel | **Median free-to-paid 8%** across 200 products (Jan-2026 survey); **card-required trial 25–35%**; **freemium 3–5%**; First Page Sage (Sep-2025, 86 companies) **18.2% no-card / 48.8% card** | **Partial — developer-led only.** At an 8% × $25/mo shape the funnel produces small ACV; it cannot produce a $50k contract |
| **Sales-led mid-market** | Marketing orgs with a real web team | Platform fee + seats + services; 60–120 day cycle | Webflow Team **$2,500/mo annual contract** proves the price point exists | **Weak at entry.** Needs SOC 2, references, a seller; we are 1–3 people |
| **Agency / channel resale** | Agencies and studios | Wholesale per client site, rebilled; **10–25%** partner margin | Squarespace Circle 10/20/25%; Kinsta Agency $170/mo + $30/site; Webflow affiliate 50%/12mo | **Strongest.** One partner brings N tenants; multi-tenancy is the product they resell |
| **Template / marketplace** | SMBs, solo builders | Low price, high volume, marketplace fee | Framer/Webflow template ecosystems exist (terms not read) | **Wrong shape.** Sells the finished artifact and competes with our own tenants' agencies |
| **Vertical SaaS ("Shopify for X")** | Founders of a vertical operator | Platform fee + per-tenant | Sanity **$999/mo per dataset** is the nearest verified per-tenant anchor | **Strong, later.** Needs vertical depth (bookings, compliance, payments) we do not have today |
| **OEM / embedded ISV** | Product teams embedding a storefront or admin surface | Annual license + per-tenant; we are invisible | Retool's builder/internal-user split shows buyers already budget for embedded app infrastructure | **Strong and underrated.** No brand competition, no end-user support burden |

**The infrastructure rule of thumb (unchanged, now stress-tested by price data).** A motion works for infrastructure only if
the buyer's alternative is *building it themselves* rather than *buying a finished site*. The verified prices make this
concrete: a buyer whose alternative is Wix anchors at **$17–25/mo** and will never fund a platform; a buyer whose
alternative is six months of engineering anchors at **$999–$2,500/mo** and will. That single price gap is the segment test.

**Why the 8% conversion number should change the plan, not just the forecast.** If the median free-to-paid rate is 8%, a
self-serve motion needs ~125 qualified signups per 10 customers. A 1–3 person team can generate that only with a
distribution asset it does not yet have (an OSS repo with real stars, or a channel). **Conclusion: self-serve is a
*conversion* mechanism to add after the wedge is proven, not the entry motion.** The entry motion is channel/design-partner.

### F7. A credible "first 10 customers" path for a 1–3 person team

| Phase | Weeks | Action | Target | Success criterion (numeric) |
|---|---|---|---|---|
| 0 — Pick the wedge | 1 | Choose **one** of agency or OEM; do not run both. Build the benchmark sheet from §F2 first | 20 warm-intro names from founder network, prior employers, agency Slacks/Discords | 10 booked conversations |
| 1 — Discovery, no demo | 2–3 | Ask what they pay today, **per what unit**, and what breaks. Quote the verified benchmarks back at them ($15–25/site, $39/seat, $999/dataset) and watch which number they react to | 10 agencies or ISVs | ≥6 can state a current per-unit price; ≥3 describe a capacity failure ("can't ship fast enough", "can't prove who approved") |
| 2 — Concierge design partner | 3–6 | Hand-build their first tenant on our stack *with* them; no self-serve | 3–5 partners, 90-day free, letter allowing a case study | All 3–5 live on a real domain; ≥2 using multi-tenant or release features weekly |
| 3 — Price the renewal before it is due | 8–10 | Publish the price at day 60, not day 90 — platform fee + included action allowance, not a per-site number | 3–5 partners | ≥2 say yes or negotiate (not "let's talk later"); ≥1 prepays at a discount |
| 4 — Convert and reference | 12–13 | Convert at day 90; ask for one named reference and one intro | 3–5 partners | 3–5 paid; 2 public references; 5+ inbound intros |
| 5 — Repeatable unit | 14+ | Only now write the pricing page and self-serve onboarding | Next 10 | CAC and payback measurable per deal; conversion vs the 8% benchmark |

Three rules that make this credible rather than theatrical:
1. **Free must have an end date and a price attached from day one.** "Free forever for design partners" produces
   enthusiastic users and zero pricing information.
2. **The conversion decision is a date, not a feeling.** Day 90, published price, yes/no/negotiate.
3. **One segment, one motion.** Running agency and OEM simultaneously with 1–3 people does neither.

**Why 10 is the right number, not 100.** Channel-sourced deals concentrate: one agency partner with 20 client sites can
plausibly represent a third of early ARR, and per-dataset/platform pricing means each of 10 customers is a $12k–$30k line
rather than a $300 line. Ten platform customers at a $1k–2.5k/mo platform fee is $120k–$300k ARR — larger than 400
self-serve sites at Webflow's $25 price point, with 1/40th of the support surface.

### F8. Do design partners convert to paid? — what the evidence actually supports

**Still no strong external evidence.** Nothing I could reach measures design-partner → paid conversion; DDG queries for it
returned no results before the search endpoint started refusing requests, and what circulates publicly is (a) vendor case
studies about *successful* partners (survivorship by construction), (b) accelerator advice that is a norm not a
measurement, and (c) anecdote. **Do not put a conversion percentage in an investor deck.** The one adjacent *measured*
number is the 8% median free-to-paid rate (§F6), and it measures self-serve signups, not design partners — do not
substitute one for the other.

What can be measured cheaply, and should be, inside our own sprint:

| Metric | Definition | Why it is the real signal |
|---|---|---|
| Live-on-domain rate | Partners with a real domain on the platform ÷ partners started | Separates curiosity from commitment; the strongest single predictor |
| Weekly-active tenant rate | Partners touching multi-tenant or release features weekly | Tests whether our *differentiators* are the reason they stay, not free hosting |
| Day-90 conversion | Partners who pay at the published price ÷ partners started | The only number that matters for the model |
| Discount depth accepted | Average discount needed to close | Tells us whether list price is real or fictional |
| Reference willingness | Partners willing to be named | Social proof is the scarce asset for the next ten deals |

**Hypothesis to test, not assume:** 30–50% day-90 conversion at a 30–50% design-partner discount. If actual conversion is
below ~20%, the wedge is wrong or the product is not solving a capacity problem.

### F9. Our own ladder against the verified market

| Our claim | Source | Date | Confidence |
|---|---|---|---|
| Tiers are Free self-host, Starter `$99`, Pro `$199`, Business `$499` per month, Enterprise custom | [`PRODUCT.md` L215–L221](../../product/PRODUCT.md#L215-L221) | repo read 2026-11-20 | high (that this is our plan) |
| Enterprise ACV assumed `$50k–$500k`; streams include managed hosting, enterprise contracts, AI credits, marketplace rev-share, **no GMV fee** | [`PRODUCT.md` L223–L229](../../product/PRODUCT.md#L223-L229) | repo read 2026-11-20 | high (as our stated plan) |
| In-repo competitor prices (Unbounce `$99–399`, Instapage `$199–599`, VWO `$399–999`, Dynamic Yield `$80k+`, Optimizely `$50k–500k+`) are **unsourced in the repo and were not verified today** | [`PRODUCT.md` L183](../../product/PRODUCT.md#L183) | repo read 2026-11-20 | **low** |
| Verified category prices: site **$15–25/mo**, editor seat **$39/mo**, platform/tenant **$999–2,500/mo** | §F2 rows | 2026-11-20 | high |
| `$99/mo` is ~**4×** the per-site retail ceiling ($25) and ~**1/10** the per-tenant platform anchor ($999) | arithmetic over §F2 | 2026-11-20 | high (arithmetic), med (that buyers see it this way) |

**The inconsistency, stated with numbers this time.** A `$99` entry tier is below what a platform buyer expects to pay for a
tenant (1/10th of $999) and above what an agency expects to pay for a site (4× $25). It also barely survives the verified
channel discount: $99 less a 25% partner discount is $74, and the agency still has to make a margin on it. Either sell
tenant capacity at $500–$1,500/mo, or sell the merchant outcome at $25–$50/mo — **the middle is not a market.**

---

## Player / project table

Price entry points are now sourced where the page was readable. Two rows remain blank because the page defeated the
fetch path — those say so rather than guessing.

| Name | What it is | Buyer | Price entry point (verified 2026-11-20) | Strength | Limit | Source |
|---|---|---|---|---|---|---|
| **Webflow** | Visual site builder + CMS, agency-heavy | Marketing teams, agencies | **$15/mo** Basic, **$25/mo** Premium (yearly); **$2,500/mo** Team platform; enterprise quote | Category default for agency-built sites; ladder now reaches platform pricing | Governance multi-tenant story is Enterprise/Team-gated; not an app runtime | `webflow.com/pricing` |
| **Framer** | Design-first site builder | Designers, small studios | **$10/mo** Basic, **$30/mo** Pro; editor **$20/mo**; locale **$20** | Fastest design-to-site loop; template distribution | Weak CMS/commerce depth; no tenancy ops | `framer.com/pricing` |
| **Wix Studio** | Agency-oriented site platform | Agencies, SMBs | **$17.77/mo** Light … **$159.77/mo** Elite *(GST-incl., geo)* | Massive SMB distribution; agency tooling | Consumer price anchor; little infra story | `wix.com/studio/pricing` |
| **Squarespace** | SMB site builder | SMB owners | **CA$30–139/mo** (promo 21–109) | Brand + simplicity; card-only funnel | No capacity primitives; churn segment | `squarespace.com/pricing` |
| **Squarespace Circle** | Agency partner program | Agencies | **10/20/25%** off new annual subs by tier + commissions | Published, tiered channel margin | Discount-only; no tenant model | `squarespace.com/circle` |
| **Shopify (+ Plus)** | Commerce platform | SMB→enterprise merchants | **CA$37/99/389**; **Plus from CA$3,400/mo** | Ecosystem + payments; agencies build on it | Theme/runtime constraints; Plus is sales-led | `shopify.com/pricing` |
| **Retool** | Internal-tools builder | Eng/ops teams | **$10–50/mo per builder** + **$5–15/mo per internal user** + **$4–8/mo per external user** + runs | Sets SSO/RBAC/audit expectations; clean per-unit model | Internal-only; external users get expensive at scale | `retool.com/pricing` |
| **Softr** | No-code portals on Airtable/DBs | SMB ops, client portals | **$19/99/329/mo** + **$5–20/mo per app user** | Fast client-portal wedge | Complexity ceiling; thin governance | `softr.io/pricing` |
| **Sanity** | Headless CMS, content-as-data | Dev-led product teams | **$15/seat/mo**; **+$999/mo per dataset**; +$299/$799 add-ons | Per-tenant pricing precedent at ~$1k/mo; developer love | Buyer is engineering, not marketing ops | `sanity.io/pricing` |
| **Vercel** | Frontend cloud | Dev teams | **$20/mo** Pro incl. **$20 credit**, then metered | Default deploy target; developer trust | Usage bills scare finance; no tenancy model | `vercel.com/pricing` |
| **Lovable** | AI app generator | Founders, devs, PMs | **$25/mo** Pro, **$50/mo** Business, 100 credits, unlimited users | Raw generation speed and mindshare | Generated artifact has no governance/tenancy/release path — **our opening, if buyers pay for it** | `lovable.dev/pricing` |
| **Kinsta** (managed WP) | Managed WordPress hosting | Agencies, SMB | **$35/mo** single; **Agency from $170/mo** + **$30/site** | Per-site agency pricing precedent; channel | Commodity hosting; no spec/release layer | `kinsta.com/pricing` |
| **Bubble** | No-code app builder | Non-technical founders | `no verified figure` (JS shell; workload units) | Real app runtime, not just pages | Usage pricing confuses buyers | `bubble.io/pricing` (unreadable) |
| **Contentful / Storyblok / Glide** | Headless CMS / portals | Mid-market content teams | `no verified figure` (429 on fetch) | Enterprise content credibility | Content-only; no delivery/release control | vendor pricing pages |
| **Yext / Uberall** | Multi-location listings + local pages | Franchisors, multi-location brands | `no verified figure` — no public per-location list price surfaced | Existing per-location budget and franchisor relationships | Listings/SEO scope, not app runtime | vendor pages |
| **Adobe Commerce / Sitecore / Optimizely** | Enterprise DXP/commerce suites | Enterprise marketing + IT | `no verified figure` (quote-only) | Ceiling of the market; procurement vocabulary | Slow, services-heavy; not our entry point | vendor pages |

---

## So what for market entry

- **Kill the `$99` headline tier — the price data now proves it is in a dead band.** Verified retail for a professional
  site is **$15–25/mo**; verified platform/tenant pricing is **$999–$2,500/mo**. `$99` is 4× the site price and 1/10th the
  tenant price, so it reads as an expensive website to an SMB and a toy to a platform buyer. **This kills the idea "SMB
  self-serve at $99"**, and the kill is now evidence-backed rather than stylistic.
- **Price the tenant, at `$499–$1,500/mo`, benchmarked to Sanity's $999/dataset and Webflow's $2,500/mo Team.** That is the
  one verified band where the buyer's alternative is "build it ourselves", the buyer owns a budget line, and our
  permission/release/audit triad is the reason they can ship. Include an action allowance; overage metered, capped.
- **Segment: agencies for reach, OEM/ISV for ACV — not SMB, not mid-market marketing.** Verified channel margin is
  **10–25%** (Squarespace Circle), so an agency wedge works only if list price is high enough to hand over a quarter of it
  and still leave the partner a rebill margin. A $15–25/site price does not support a partner; a $999/tenant price does.
- **Motion: channel + design partners first, self-serve later.** With a verified median free-to-paid rate of **8%**, a
  self-serve funnel needs ~125 signups per 10 customers and yields $250/mo-ish ACV. Channel/design-partner deals yield
  $12k–$30k/yr per customer with no funnel. Add self-serve as a *conversion* mechanism once the wedge is proven.
- **Charge for the platform, discount nothing that a partner needs to resell.** Concretely: publish a base platform fee,
  per-tenant increments (Kinsta's "$170 + $30/site" is the shape agencies already buy), included editor seats (Webflow
  charges $39/full seat — we should undercut on seats to win editors and make it back on tenants), and a 20–25% partner
  discount that is *published*, because Squarespace publishing 10/20/25% sets the expectation.
- **Do not build a template marketplace.** It prices against $15–25 finished sites, i.e. the exact anchor that makes a
  $999 tenant look absurd, and it competes with the agencies we need as channel.

---

## Open questions

| # | Question | Why it blocks a decision | Cheapest way to answer |
|---|---|---|---|
| Q1 | What does a mid-size agency *actually* pay per client site, all-in (plan + seats + hosting + plugins)? | Sets whether the agency wedge supports a $499+ tenant price or only a $25 site price | 10 agency calls with §F2 benchmarks in hand; 1 week |
| Q2 | Is a "tenant" the unit a buyer would accept a $999/mo charge on, or does that require a dataset-like isolation story? | Sanity's $999 is per *dataset*, a technical boundary; a tenant is a commercial boundary | 5 platform-buyer interviews; 2 weeks |
| Q3 | Do incumbents' platform tiers already include SSO, audit logs, approval gates? | If yes, "governance" cannot be a paid differentiator (T6's absorption risk) | Read Webflow Team + Retool Business feature lists (partly done: Team advertises "site activity log & API", "enhanced security & compliance") |
| Q4 | What is the real day-90 design-partner conversion rate at a published price? | The model's most sensitive input; currently a hypothesis | Our own sprint; 90 days, no cash |
| Q5 | Do franchise systems fund per-location platforms centrally or via franchisee fees? | Decides who signs and whether per-location pricing is collectible | 3 franchisor calls + one FDD; 1 week |
| Q6 | What are COGS per generated+verified tenant page (LLM + eval + edge)? | Without it no price is defensible; it is internal measurement, not market | Instrument eval cost tiers already in the repo; 2–3 days |
| Q7 | Is the buyer's alternative really "build it ourselves"? | The whole infrastructure thesis rests on it; if their alternative is Wix we lose at $17/mo | Folded into Q1 calls |
| Q8 | Would agencies pay a platform fee *instead of* per-site, or do they need per-site to rebill? | Decides the shape of the agency SKU, not just its price | Q1 calls; ask them to draw their invoice |

---

## Source list

**External, fetched and read 2026-11-20 via `curl --resolve` (public DNS 1.1.1.1):**

- `https://webflow.com/pricing` — site plans $15/$25, Team $2,500/mo, seats $39/$15, ecommerce $29/$74, add-ons.
- `https://webflow.com/partners` — affiliate 50% back for 12 months.
- `https://www.framer.com/pricing/` — $0/$10/$30, editors $20/$10, locale $20, events $50/500k, hosting $200.
- `https://www.wix.com/studio/pricing` — $17.77–$159.77 (GST-incl., geo).
- `https://www.squarespace.com/pricing` — CA$30–139 (geo, promo pricing).
- `https://www.squarespace.com/circle` — 10/20/25% partner discounts, commissions.
- `https://www.shopify.com/pricing` — CA$37/99/389, Plus from CA$3,400 (geo).
- `https://retool.com/pricing` — $10/$50 per builder, $5/$15 internal user, $4–8 external user, $75/5k runs.
- `https://www.softr.io/pricing` — $19/$99/$329, app users $5–20, domain $15.
- `https://www.sanity.io/pricing` — $15/seat, +$999/dataset, +$299/+$799 add-ons.
- `https://vercel.com/pricing` — $0/$20, $20 credit, metered rates.
- `https://lovable.dev/pricing` — $0/$25/$50, 100 credits.
- `https://kinsta.com/pricing/` — $35 single, Agency $170/mo, +$30/site (Black-Friday promo live).
- `https://www.grandviewresearch.com/industry-analysis/website-builder-market-report` — $4.7B 2025, $5.3B 2026, $15.5B 2035, 12.7% CAGR.
- `https://www.futuremarketinsights.com/reports/headless-cms-software-market` — $973.8M 2025, $1,193.9M 2026, $9.16B 2036, 22.6% CAGR (updated 2026-10-29).
- `https://blog.tooljet.com/gartner-forecast-on-low-code-development-technologies/` — reports Gartner Nov-2025 forecast: $58.2B by 2029, 14.1% CAGR (**secondary**).
- `https://www.1capture.io/blog/free-trial-conversion-benchmarks-2025` — median free-to-paid 8% (200 products, Jan-2026 survey); card trial 25–35%; freemium 3–5%; cites First Page Sage Sep-2025 (18.2%/48.8%).

**Failed to read (do not cite until fetched):** `bubble.io/pricing` (JS shell, 66 chars), `contentful.com/pricing` (HTTP
429), `wpengine.com/pricing` (404), GVR DXP and AI-codegen slugs (404 shells), `shopify.com/pricing?country=US` and
`squarespace.com/pricing?country=US` (both still geo-served CA$ — the geo-lock is IP-based, not query-based).

**Internal, checkable today (high confidence as statements about this repo):**

- [`docs/product/PRODUCT.md`](../../product/PRODUCT.md) — revenue model `$99/$199/$499`, Enterprise `$50k–$500k` ACV,
  "no GMV fee", and the unsourced competitor price table at L183.
- [`docs/2026-11-20/MARKET-ENTRY-ANALYSIS.md`](../MARKET-ENTRY-ANALYSIS.md) — framing, as-built inventory, research protocol.
- [`docs/2026-11-20/research/T6-governance-trust.md`](T6-governance-trust.md) — absorption risk for "governance as a SKU".
- [`docs/2026-10-24/RFC-EVAL-SERVICE.md`](../../2026-10-24/RFC-EVAL-SERVICE.md) — eval cost tiers (the COGS constraint).
- [`docs/2026-10-31/EDGE.md`](../../2026-10-31/EDGE.md) — edge cache/KV costs (second half of the COGS constraint).

**Public data for bottom-up sizing (free, no subscription):** Census SUSB annual establishment counts; BLS QCEW industry
employment; NAICS `541511` (custom computer programming) and `541430` (graphic design); franchise disclosure documents.

---

## Unverified / assumption

Explicitly not evidence. Nothing here may be quoted externally or merged into the main analysis without a source.

| # | Assumption | Basis | What would prove it wrong |
|---|---|---|---|
| A1 | Agencies hold 10–50 client sites each, giving $3k–$40k/yr platform spend | Derived: verified per-site prices × unit counts | Agency interviews showing median site counts of 2–5 |
| A2 | Mid-market platform deals land $6k–$60k/yr | Derived: $2,500/mo Team + 5–15 seats + add-ons | 5 mid-market buyers' actual contracts |
| A3 | A $499–$1,500/mo tenant price is acceptable to platform buyers | Anchored on Sanity $999/dataset and Webflow $2,500/mo Team; **not tested with a buyer** | 5 pricing conversations that reject the number |
| A4 | 4–10 week mid-market cycle, 3–9 month franchise cycle | Procurement structure reasoning | Tracked cycle times from our own pipeline |
| A5 | 30–50% of design partners convert at day 90 at a 30–50% discount | Hypothesis chosen to be falsifiable; no external measurement exists | Our own sprint (this is the point of §F8) |
| A6 | Agencies and ISVs tolerate rough edges for margin/capacity | Inference from their business model | Interviews where polish requirements dominate |
| A7 | Per-end-customer pricing would damage expansion revenue | Contradicted in part by Retool's working external-user tiers; the *declining* rate ($8→$4) is the real warning | A vendor successfully metering end customers at a rising rate |
| A8 | AI-action metering is acceptable to mid-market buyers if capped | Analogy to Lovable/Vercel/Retool credit models, all verified | Procurement feedback rejecting usage pricing |
| A9 | No public per-location list price exists for multi-location SEO platforms | Absence of evidence from the pages I could reach — **not** proof of absence | A published Yext/Uberall price sheet |

**What I will not do:** turn any of A1–A9 into a number in a table that looks sourced. The verified rows in §F2 are the
evidence floor for this track; everything above them is arithmetic or judgement, labelled as such.
