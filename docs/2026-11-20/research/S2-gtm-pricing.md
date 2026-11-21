# S2 — Positioning, motion and pricing (synthesis pass 2)

**Date:** 2026-11-20 · **Owner:** agent-16 (synthesis) · **Parent:** [`MARKET-ENTRY-ANALYSIS.md`](../MARKET-ENTRY-ANALYSIS.md)
**Scope:** the five decisions the lead asked for: category, motion, packaging/price, wedge sequence, objection handling.
**Status:** synthesis over T1–T7. Every load-bearing number is either sourced in a track (carried with its confidence
label), or was fetched fresh for this pass and marked as such. Nothing here is a merged edit — the canonical doc is
the lead's to change.

## Confidence convention carried from the tracks

| label | means |
|---|---|
| **(high)** | read off a vendor's own page, a company release, or a filing on 2026-11-20 (or the date shown) |
| **(med)** | derived arithmetic over high-confidence rows, or a reputable third-party dataset |
| **(low)** | aggregator, absence-of-evidence, or single-source vendor claim |
| **assumption** | reasoning with no source; must not be quoted externally |

## 0. What I actually read, and what is partial

Seven tracks plus two internal documents. Four of the seven are complete for their scope; three carry gaps that
constrain what this synthesis may assert.

| File | State | What is partial / missing | How I used it |
|---|---|---|---|
| [`T1-ai-builders.md`](T1-ai-builders.md) | Complete first pass (no prior version existed) | **Webflow, Wix Studio and GoDaddy Airo pricing unread** (blocked/403); Softr and Durable numerals did not render | Segment/price bands and the "governance is being bundled" reading. T1's Webflow row is superseded by T7, which *did* read it |
| [`T2-funding-outcomes.md`](T2-funding-outcomes.md) | **Pass 1 only** — no verification pass | Many rows are aggregator-sourced (Sacra, Tracxn, PitchBook) and marked low; no ARR/churn/margin disclosed by any player | Capital direction, control-plane multiples (12–18x vs 33–66x), failure modes. Not used for any price |
| [`T3-cms-incumbents.md`](T3-cms-incumbents.md) | First pass | **Wix, Payload pricing, WordPress VIP list price unverified**; agency sentiment is explicitly the author's inference — **no agency interview or survey was obtained** | The four-cell test (page type / app screen / permissions / rollback) and the $2,500/mo governance paywall. The agency-pain claim remains unverified |
| [`T4-commerce-whitelabel.md`](T4-commerce-whitelabel.md) | Verification pass 2 | **Bubble / Softr / Glide prices are pass-1 carry-overs, not re-verified**; Duda per-site rate was not extractable (I closed that gap — see below) | Per-tenant economics, Duda/Vendasta/BigCommerce ladders, the "compliance-at-SMB-price arbitrage" argument |
| [`T5-genui-standards.md`](T5-genui-standards.md) | Pass 1, 14 primaries | Open-JSON-UI unresolved; whether ChatGPT is an MCP Apps host is contradictory across sources | Only one thing here is priced: the JSON-UI format is free (A2UI, json-render, AG-UI) and the generation call is $0.001–0.002. That kills any format-shaped pitch |
| [`T6-governance-trust.md`](T6-governance-trust.md) | Verification pass 2, strongest file in the set | **Our own audit half is design-only** — integrity hash never computed, no export, no SIEM; and "who values the record" is untested (its Q3) | The absorption argument, the builder-boundary quote, and the conclusion that governance is a tier upsell, not a SKU. Its own caveat is load-bearing for §3.4 |
| [`T7-buyer-pricing-gtm.md`](T7-buyer-pricing-gtm.md) | Verification pass 2 | **Its prices were fetched by `curl --resolve`, not by the tool**, because the bridge was returning 429; 7 rows still unverified (Bubble, Contentful/Storyblok/Glide, Yext/Uberall, DXP). I did not re-verify them; I re-read the two that matter most (below) | The price ladder and the segment table. Its `$99`-is-dead finding is the spine of §3 |
| [`MARKET-ENTRY-ANALYSIS.md`](../MARKET-ENTRY-ANALYSIS.md) | §1 (as-built inventory) is the only filled section | §2–§9 are placeholders ("to be filled by tracks") | Used strictly as the inventory of what exists, not of what is proven |
| [`DIFFERENTIATION-WITH-EXAMPLES.md`](../../2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md) | Marked design/reference, not implementation proof | Contains an investor one-liner — *"priced at $99, not $50k"* — that the verified price data now **contradicts**. Flagged in §3.6, not edited |
| [`AUTHORITATIVE-ROADMAP-CURRENT.md`](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md) | Current planning reference (last update 2026-10-04) | P0 deployment verification (Wrangler/Cloudflare, production webhook, custom domains, rollback/health checks) is **outstanding**; Orders is read-only, no refunds/fulfilment; personalization is local-scope only | Decides which motions we can physically run in Q4 — see §2.2 |

### New evidence fetched for this pass (not in any track)

`web_search` was rate-limited (HTTP 429, `retry_after_seconds` ≈ 85,500). `read_page` fell back to its local fetch
engine and worked. Three fetches changed the analysis; one failed.

| # | Source | Claim | Conf |
|---|---|---|---|
| N1 | [Vendr — Webflow pricing](https://www.vendr.com/marketplace/webflow) (accessed 2026-11-20) | **Median Webflow buyer pays $37,800/yr** (135 purchases; low $10,000, high $81,540; average saving 14.14%) | **med** — third-party contract dataset, buyers self-selected by using Vendr |
| N2 | [Vendr — Retool pricing](https://www.vendr.com/marketplace/retool) (accessed 2026-11-20) | **Median Retool buyer pays $66,000/yr** (159 purchases; low $24,800, high $152,800; average saving 18.56%) | **med** — same caveat |
| N3 | [Vendr — Lovable](https://www.vendr.com/marketplace/lovable) (accessed 2026-11-20) | **Median Lovable buyer pays $48,000/yr** (low $24,000, high $100,000); Vendr lists four products: Free / Pro / Business / Enterprise | **med** — same caveat; **this is the single most useful number in the file** because it prices the objection "Lovable is free" |
| N4 | [Duda pricing](https://www.duda.co/pricing) (accessed 2026-11-20) | White Label **$199/mo monthly, $149/mo annual**, 4 Core projects included; **price per additional published project ≈ $17/mo or $168/yr** (a $19/mo monthly-billed variant is shown); **99.5% uptime guarantee**; unlimited client accounts; SSO and API on **Custom only** | **high** (vendor page, read directly) |
| N5 | `duda.co` comparison page (Duda vs Lovable) | Page exists in Duda's own nav — an incumbent is already framing us as an alternative to an AI builder — but the body is JS-rendered and returned a CSS blob | **low** — existence only, do not quote the content |

**What N1–N3 change.** T7 compared list prices and concluded the platform band is $999–$2,500/mo. The contract data
says the *realised* annual spend is higher and more consistent than the list ladder implies: a mid-market buyer of
Webflow pays **$37.8k/yr**, of Retool **$66k/yr**, of Lovable **$48k/yr**. Our entire proposed ACV range
($12k–$30k) therefore sits **below** what these buyers already spend on a single adjacent tool. That is the strongest
available answer to "we already have X" and to "you're expensive" — and it is also a warning: if we come in at $99/mo
we are not cheap, we are *unserious*, because we are the only vendor in the stack asking for a number no one in the
buying centre has ever approved.

---

## 1. The category question

### 1.1 The answer, stated before the argument

We are not in the website-builder category, the app-builder category, or the generative-UI category. Those three are
priced at $0–$25/site, $0–$50/workspace, and $0.001–$0.002/call respectively, and we lose all three comparisons on
price and on distribution ([T1](T1-ai-builders.md), [T5](T5-genui-standards.md)).

We sell into the category that **already has the budget and already has a buyer: platform operations for a fleet of
web surfaces** — release control, tenant provisioning, per-tenant permissions, and a retained record of who approved
what. The closest realised price points are not site plans; they are the platform tiers and the control planes:
Webflow Team at **$2,500/mo** ([T7](T7-buyer-pricing-gtm.md)) with a median realised contract of **$37.8k/yr** (N1),
Retool Business at **$50/builder + $15/internal user** with a median of **$66k/yr** (N2), Langfuse charging
**$2,499/mo** to get audit logs ([T6](T6-governance-trust.md)), and Appsmith's **$2,500/mo for 100 users**
([T1](T1-ai-builders.md)).

The honest complication, which most of the tracks skate over: **we do not get to create a category.** A new-category
pitch means a new budget line, which means a CFO, which means a 3–9 month cycle we cannot run with 1–3 people
([T7](T7-buyer-pricing-gtm.md)). So the practical instruction is narrower than "pick a category": *attach to one
existing budget line, borrow another category's vocabulary, and let the expansion move us up.*

The budget line to attach to first is the **agency's delivery/hosting line** (they already pay it monthly, to Kinsta,
Duda, Webflow and Bubble). The vocabulary to borrow is **release/platform operations** — "channels", "rings",
"rollback", "approver", "tenant" — because that vocabulary is priced in four figures a month and it is the vocabulary
our as-built capabilities actually match ([§1 of the market-entry analysis](../MARKET-ENTRY-ANALYSIS.md)).

### 1.2 The language that costs us money

Each of these phrases invites a comparison we lose. This is not a style note; every row is a price we cannot defend.

| Phrase we might use | Who it makes us comparable to | The price it invites | Why we lose it | Source |
|---|---|---|---|---|
| **"AI website builder"** | Webflow, Duda, Framer, Squarespace, Wix | **$14–25/site/mo**; Duda additional project **$17/mo or $168/yr**; Squarespace CA$30–139/mo | 3–10× under our cost floor; our edge + eval + support cannot run on $17 | [T7](T7-buyer-pricing-gtm.md), N4 |
| **"AI app builder" / "vibe coding platform"** | Lovable, Bolt, v0, Replit, Base44 | Free; **$16–50/mo** (Base44 $16, Replit $20, Lovable/Bolt $25, v0 $30) | The generation leaders have $2.4B+ of equity, 60M projects and 33–66× marks behind them; competing here is competing on the one axis we cannot win | [T1](T1-ai-builders.md), [T2](T2-funding-outcomes.md) |
| **"No-code / low-code platform"** | Retool, Appsmith, Budibase, Bubble, Glide | **$10–50/builder/mo**; Budibase **self-hosted free, unlimited users**; Appsmith free ≤5 users | Free OSS at the bottom and a $2,500/mo enterprise anchor at the top; the middle is where we would sit, and it is empty for a reason | [T1](T1-ai-builders.md) |
| **"Headless CMS" / "the CMS with AI"** | Contentful, Sanity, Storyblok, Prismic, Payload, Directus, Strapi | **$0** (Prismic free tier, Payload, Directus OSS) to **$15/seat**; Contentful sold for ~$1.0–1.5B versus a $3B 2021 mark | We would inherit a deflating multiple on a content-only scope we do not have | [T3](T3-cms-incumbents.md), [T2](T2-funding-outcomes.md) |
| **"Generative UI" / "our JSON UI format"** | A2UI (Apache 2.0, v1.0), json-render (free npm, 41 components), AG-UI, MCP Apps, Thesys/OpenUI | **$0** for the format; **$0.001–0.002/call** for hosted generation | The format was standardised twice in twelve months by Google and by OpenAI+Anthropic. It is now a free dependency, not a product | [T5](T5-genui-standards.md) |
| **"AI governance" / "AI security for generated code"** | Lovable (auto-scan that can block publish), Snyk (free tier), Langfuse (free hobby), Vanta, Escape | **$0** floor; governance gated to top tiers (**$50/builder** Retool, **$125/mo** Glide, **$2,499/mo** Langfuse) | Six verified vendors gate governance to a tier and none sells it as a line item; a standalone SKU has no price anchor and no budget line | [T6](T6-governance-trust.md) |
| **"White-label site builder"** | Duda, Vendasta, GoDaddy Pro, Wix Studio | Duda WL **$149/mo** + **$17/project**; Vendasta **$99/$499/$999** minimums | Undersells us by ~5–10× and puts us in a feature fight with a 4-included-sites bundle | N4, [T4](T4-commerce-whitelabel.md) |

**Two phrases survive**, and only because they are not category claims but *descriptions of the unit of sale*:
**"per-tenant release control"** and **"the record of what you shipped"**. Neither appears on any verified competitor
pricing page ([T1](T1-ai-builders.md) — no player sells "one spec, N isolated tenants, per-tenant release + audit" as
a first-class object; [T4](T4-commerce-whitelabel.md) — no vendor documents per-tenant rings at any price, absence of
evidence).

### 1.3 Five candidate positioning statements

Each is a real sentence we could put on a page. The column that matters is the fourth: what the buyer will compare
us to, and therefore what price they will expect.

| # | Statement | Target buyer | The comparison it invites | Price it implies | Verdict |
|---|---|---|---|---|---|
| **P1** | "The release control plane for AI-built surfaces: every generated screen passes a gate before a user sees it." | Platform eng / DevOps lead at a company already shipping AI-built internal apps (Zillow-shaped: ~600 seats, >7k apps) | LaunchDarkly ($0 unlimited seats, approvals Enterprise-only), Statsig ($150/mo), Vercel | $0 floor → enterprise upsell; **we would be a feature of a free product** | **Do not lead.** LaunchDarkly already markets "Release AI-built code" and ships Release Autopilot ([T6](T6-governance-trust.md)). This is a road, not a door |
| **P2** | "Run 50 client sites on one control plane: per-client isolation, per-client release, per-client audit — without hiring a delivery coordinator." | **Agency founder / ops partner (5–100 staff, 10–50 client sites)** | Duda White Label ($149/mo + $17/project), Kinsta Agency ($170/mo + $30/site), Bubble Team ($349/mo), Webflow Agency ($35/mo + client seats) | **$300–$1,500/mo** — the band T3 and T7 independently reached | **Lead with this.** Shortest cycle (1–3 weeks), published channel margin exists (10–25%), and the buyer feels the pain as headcount |
| **P3** | "Every location its own site, brand and pricing centrally controlled: one tenant per location, one release ring for the fleet." | Franchisor brand ops / multi-brand portfolio owner (20–500 locations) | Vendasta Custom Enterprise, Wix Enterprise partner networks, BigCommerce multi-storefront ($30–$100, capped at 8), Yext (no public price) | **Platform fee + per-tenant**, four figures/mo | **Second.** Highest ACV fit, slowest cycle (3–9 months), needs the P2 reference first |
| **P4** | "The system of record for what you shipped: artifact digests → checks passed → named approver, per tenant, retained and exportable." | The person whose name is on the MSA — agency principal, platform owner, security lead | Vanta (SOC 2 evidence, no public price), Escape/pentest reports, Lovable's AIUC-1 certification and audit-ready pentest report | No natural price; must be a **tier delta** | **Never sold alone.** T6's conclusion, and it is correct: every vendor bundles it. Sell it as the reason to upgrade from P2's publish tier to its operator tier |
| **P5** | "A composed front-end platform where marketing can add a page type and ops can add an app screen, under roles, with one-click rollback." | Mid-market marketing / digital (50–500 staff) with a real web team and IT review | Webflow Team ($2,500/mo), Contentful Enterprise, Storyblok Premium, Sitecore-class DXP | **$30k–$60k/yr** (N1: median Webflow $37.8k) | **Hedge for a later quarter.** Best price, worst fit today: needs SOC 2, references, procurement, and a seller |

**Recommended pairing, not a single line.** Use **P2's sentence as the headline**, **P5's vocabulary as the
price frame** ("this is a platform, not a site"), and **P4's artifact as the proof in the room** (the exportable
release record is the demo moment, not the pitch). P1 and P5 are the two ways we lose if we lead with them.

### 1.4 The one sentence not to say

> "It's like Lovable, but with governance."

This sentence hands the buyer a price anchor of $25/mo, a free tier, and a comparison to a company with a $13.3B mark
and 60M projects ([T2](T2-funding-outcomes.md)) — and then asks them to pay 30× more for a difference they have not
yet been taught to want. The replacement sentence is *"Lovable gives you an app. We give you forty of them, isolated,
with a release gate and an audit trail your client's IT will accept."* The number of tenants in that sentence is the
whole pitch: it is the only claim in the market that nobody prices, because nobody sells it.

---

## 2. Motion analysis

### 2.1 What each motion demands operationally

The tracks rank motions by *fit*. This table ranks them by **what they cost us to operate**, because with 1–3 people
the operational bill arrives before the revenue does.

| Demand | Self-serve (PLG) | Sales-led (mid-market / enterprise) | Agency channel (sales-assisted resale) | Vertical partner-led (franchise / ISV OEM) |
|---|---|---|---|---|
| **Unit of sale** | one workspace or one site | platform + seats, annual | platform + per-client-tenant, monthly or annual | annual licence + per-tenant, multi-year |
| **Billing** | card, self-serve, tax/VAT by jurisdiction, dunning, credit top-ups, plan-change proration, refund policy | PO + invoice, net-30/60, MSA, DPA, security addendum, annual prepay | card→invoice; partner needs **wholesale pricing + rebill rights**; must expose per-client usage so they can re-invoice | invoice, multi-entity, sometimes per-territory; **billing pass-through** to the partner's customers |
| **Billing evidence** | Stripe-class self-serve; credits expire (Lovable: 2 months monthly / 1 month after annual) | Vendasta puts **invoiced billing on Custom only**; Webflow Enterprise sells "custom billing and invoicing"; Contentful takes bank transfer | Vendasta: **2.9% + $0.30** per transaction, branded invoices and payouts — i.e. partners expect to be merchant of record | Saleor charges **$18,000** onboarding and rebates it over year one — proof that partner onboarding is itself a priced artefact |
| **Onboarding** | docs, templates, in-product checklist, no human. Our gap: no self-serve tenant provisioning wizard | solutions engineer, migration plan, 4–10 weeks | **concierge**: we build their first tenant *with* them (T7 phase 2). Requires a repeatable 2-day playbook | implementation partner or professional services; 2–8 weeks; needs a **provisioning API**, not a UI |
| **Support** | docs + community + email; must be ~zero marginal cost | named CSM, 8×5 or better, quarterly reviews | shared Slack channel, same-day answers, and **their client's questions route through them** — so our support has to be good enough to be re-sold | 24/7 or 15-minute urgent response if we touch production |
| **SLA** | none; status page only | **99.9–99.99%** with credits. Verified: Strapi **99.9% only on Business ($450/mo)**; Hygraph **99.95%**; Storyblok **99.9%/99.99%**; Contentful **99.99%**; WordPress VIP **99.95–99.99%** with **60/30/15-minute** urgent response; Duda only **99.5%** | 99.5–99.9%; the agency's client contract will demand an uptime number we must be able to pass through | 99.9%+ contractual, plus **data residency** (Hygraph sells up to 34 regions) and audit-log retention |
| **Security artefacts** | none needed to start | **SOC 2 Type II** (an observation window, not a questionnaire), ISO 27001 for EU, pen-test summary, DPA | DPA + a security answer they can forward to their client; our missing SOC 2 is survivable here, barely | SOC 2 + a real security review; ISVs will re-audit us as a subprocessor |
| **Build we must have** | metered credits, plan changes, abuse handling, self-serve domains/SSL | deployment automation, observability, health checks, rollback | multi-tenant console, white-label, per-client usage export | provisioning API, stable API versioning, per-tenant billing hooks |
| **Marginal cost per customer** | support + generation; at $25–50/mo this is the whole margin | sales + solutions engineering, 60–120 day cycle | partner management, ~1 person per 10–20 partners | partner engineering, quarterly business reviews |
| **Verdict** | **Not the entry motion.** Median free-to-paid is **8%** (card-required 25–35%, freemium 3–5%), so 10 customers ≈ 125 signups yielding ~$250/mo ACV ([T7](T7-buyer-pricing-gtm.md)). Add it later as a *conversion* mechanism | **Blocked this quarter** by our own roadmap: P0 deployment verification is incomplete, and without a deployed, rollback-tested production we cannot sign an SLA | **Entry motion.** One partner brings N tenants; the product *is* the thing they resell; cycle is measured in weeks | **Second motion**, and the highest ACV per unit of our work — but it needs the API stability and the SOC 2 that the agency wedge pays for |

### 2.2 The three operational gaps that decide the sequence

These are not market findings; they are consequences of the as-built inventory and the roadmap, and they bound what
any motion plan may promise.

1. **We cannot sign an SLA yet.** [The roadmap](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md) still lists
   Wrangler/Cloudflare deployment, production secrets and bindings, public custom-domain routing, production webhook
   URL, R2 asset deployment, and **rollback and health checks** as P0 work. Every verified enterprise tier in T3
   sells an uptime number. Until deployment verification exists, the sales-led and vertical motions are blocked by
   us, not by the buyer. **Implication: the agency wedge is the only motion whose contract we can currently honour**
   (best-effort, no SLA, monthly terms).
2. **We cannot sell the evidence pack yet.** [T6](T6-governance-trust.md) states plainly that our audit half is
   design-only: the integrity hash is never computed, and there is no export or SIEM. Its instruction is to ship the
   hash and export *before the first security review*. **Implication: §3.4's "who pays for verification" is a
   collectible price only after export ships** — until then, sell release control and tenant isolation, and let the
   record be a roadmap item with a date.
3. **Self-serve billing and tenant provisioning do not exist as self-serve.** Nothing in the as-built inventory is a
   checkout, plan-change or metered-credits flow. Every dollar of the ladder in §3.2 has to be invoiced by hand for
   the first ten customers — which is fine at 3–5 design partners and fatal at 125 signups.

### 2.3 Motion decision

**Agency channel, sales-assisted, with a published price and a partner discount — one segment, one motion, for the
first 90 days.** This is T7's conclusion and T1's, reached independently, and the operational analysis above does not
disturb it: it is the only motion where (a) the buyer's alternative is "more headcount" rather than "a cheaper site",
(b) the price we need clears the published 10–25% channel margin, and (c) we can deliver without an SLA.

Self-serve is a **Q3+ conversion mechanism**, not an acquisition channel, and its job is to convert partner-referred
tenants and inbound trials — not to find customers. Sales-led enterprise is a **post-SOC 2** motion. Vertical
partner-led is the **second** motion, entered only after one agency reference exists.

---

## 3. Packaging and price

### 3.1 The unit decision

Five candidate meters, each with a verified precedent. The choice is determined less by what we *can* measure than by
which meter does not punish the customer for growing.

| Meter | Verified precedent | What the precedent proves | Decision |
|---|---|---|---|
| **Per tenant** | Duda **$17/mo or $168/yr** per additional project (N4); BigCommerce multi-storefront **$30/$50/$100** capped at **3/5/8**; Kinsta Agency **$30/site**; Sanity **$999/mo per dataset** | Per-*site* is a retail price and it is cheap; per-*dataset* is a platform price and it is ~$1,000. A tenant is a commercial boundary, not a technical one — so it prices nearer the site than the dataset | **Primary meter, at $19–$49/tenant/mo — not $999.** T7's $499–$1,500 *per tenant* over-reads the Sanity analogy; a franchise location is not a dataset with its own compute |
| **Platform fee** | Webflow Team **$2,500/mo** annual; median realised Webflow **$37.8k/yr** (N1), Retool **$66k/yr** (N2), Lovable **$48k/yr** (N3) | Buyers approve four-to-five-figure annual platform contracts without a per-unit story | **The real revenue line.** $799–$3,500/mo, rising with tenant count |
| **Per seat** | Webflow full **$39/seat**, limited **$15**; Framer editor **$20**, content editor **$10**; Retool **$10–$50/builder**; LaunchDarkly **$0, unlimited seats**, explicitly "no per-seat pricing" | Seats are the collaboration meter; free seats protect expansion | **Do not meter seats. Give seats away** — it is the cheapest differentiator available and it prevents the agency hiding editors |
| **Per end customer** | Retool external users **$8 → $6 → $4/mo** as volume grows | Real, and *declining* — it caps revenue exactly where the customer succeeds | **Never.** Confirmed, now with the decline curve as evidence |
| **Per GMV** | Shopify **2%** third-party fee on Basic; BigCommerce **0.9%** overage; Saleor **0.8%/0.4%** | A $50M-GMV network is quoted **$100k–$400k/yr** in percentage fees | **Zero GMV take — and say so out loud.** It is the sharpest contrast against every commerce incumbent and it costs us nothing to promise |
| **Per action / credit** | Lovable 100 credits at $25 and $50; Vercel **$20 credit then metered**; Retool **$75 / 5,000 runs**; Thesys **$0.001–0.002/call** | Credit metering is accepted *when an allowance is included* | **Yes, as a cost pass-through with an allowance and a cap** — never as the headline number |

**Stated as one sentence:** we charge a **platform fee per account**, meter **tenants**, include **unlimited seats**,
pass through **generation and verification actions against an allowance with a cap**, and take **zero GMV**.

### 3.2 Price ladder hypothesis

Four tiers, deliberately only two of which we ever quote in the first quarter. **These are hypotheses.** The unit
prices are anchored on verified comparables; the packaging is mine and is untested with a buyer (T7 A3).

| | **Publish** | **Operator** ← quote this | **Network** | **Platform** |
|---|---|---|---|---|
| **Buyer** | agency's first 5 clients | agency, 10–50 client sites | franchisor / brand portfolio, 50–500 locations | ISV / OEM embedding us |
| **Platform fee** | **$299/mo** | **$799/mo** | **$1,999/mo** | **from $3,500/mo** (≈$42k/yr) |
| **Tenants included** | 5 | 20 | 50 | 100 |
| **Per extra tenant** | $39/mo | $39/mo | $29/mo | $19/mo |
| **Seats** | unlimited | unlimited | unlimited | unlimited |
| **Included** | 2 release channels, per-tenant rollback, 30-day evidence retention, SSO | + release **rings** (staging → canary → production), 12-month retention, **export (CSV/JSON)**, client-facing audit view, 99.5% target | + **provisioning API**, white-label admin, named-approver policy, SIEM/webhook export, DPA, 99.9% target | + custom SLA 99.95%, residency, SCIM, attestation pack, tenant billing pass-through |
| **Metered** | 500 actions/tenant/mo, then $0.02 (capped at 2×) | 2,000 actions/tenant/mo, then $0.02 (capped at 2×) | negotiated allowance | negotiated |
| **Not metered** | seats, end customers, GMV, bandwidth under 1M req/mo | same | same | same |
| **Anchor it sits against** | Duda WL **$149/mo** + 4 sites (N4) — we are ~2× on price and the only one with rings | **Kinsta Agency at 20 sites = $170 + 19×$30 = $740/mo**; we are $799. *"Same as your hosting, plus the control plane"* is a true, checkable sentence | BigCommerce 50 storefronts ≈ **$2,394–$2,793/mo**; Vendasta Premium **$999** + Custom; Kinsta 50 sites = **$1,640/mo** | Webflow median **$37.8k** (N1); Retool median **$66k** (N2); Lovable median **$48k** (N3) |

**Channel economics, published.** 20% partner discount at Operator, 25% at Network, and a **10% first-year referral
fee** for unaffiliated introducers. This is not generosity; it is the market's published expectation: Squarespace
Circle publishes **10/20/25%** by tier and Webflow pays affiliates **50% for 12 months** ([T7](T7-buyer-pricing-gtm.md)).
A $99 list price cannot survive a 25% discount and still leave the partner a rebill margin — a $799 one can
(net $639 to us, and the partner rebills $1,500–$2,500 per client per month in retainer, so the platform is 3–5% of
their revenue, not 30%).

**Why four tiers and not three.** The ladder exists to make the *upgrade* legible, not to sell four products:
Publish → Operator is bought for rings + retention + export; Operator → Network for the provisioning API and
white-label; Network → Platform for the SLA and the attestation pack. Each step adds exactly one thing the buyer's
*own customer* will ask for. That is the mechanism by which a $799 account becomes a $42k contract.

### 3.3 What is metered, what is capped, what is free

The COGS constraint decides this, and our COGS is **unmeasured** ([T7](T7-buyer-pricing-gtm.md) Q6: no figure exists
for a generated+verified tenant page). So these allowances are placeholders with a date, not commitments.

- **Metered, with an allowance and a hard cap (2× the included quantity, then soft-throttle):** generation actions,
  verification/eval runs, edge requests above 1M/mo, artifact storage above the tenant allowance. Vercel's
  **$0.50 per 1M requests** and Framer's **+$50 per 500k events** are the published reference rates.
- **Metered, uncapped, but negotiated:** tenant count above the included block. This is the unit we *want* to grow.
- **Free forever, deliberately:** seats of every kind, read-only client/franchisee logins, unlimited client accounts
  (Duda and Vendasta both give unlimited client accounts — it is table stakes, not a concession), and the
  client-facing audit *view* (the export is what is gated).
- **Never metered:** GMV, end customers, page views on a tenant's public site (bandwidth is metered separately),
  "AI credits" as a separate currency. One meter the buyer can reason about beats three they cannot.

### 3.4 Who pays for verification

This is the question the tracks disagree about most quietly, so it gets answered explicitly. Five candidate payers;
only one is real.

| Candidate payer | Evidence they would pay | Evidence they will not | Verdict |
|---|---|---|---|
| **The operator whose name is on the MSA** — agency principal, franchisor brand ops, platform owner | They already approve four-figure annual platform contracts (N1–N3). They cannot pass liability upstream and must answer a client questionnaire about an app *they* deployed ([T6](T6-governance-trust.md) — the liability asymmetry is the demand driver). Every verified vendor gates approval/audit to a top tier, which means buyers demonstrably pay *something* for it | Agencies resell on 10–25% margin and will absorb verification into their retainer rather than pay separately; Duda prices governance-adjacent features into a $149 plan | **Primary payer.** But it is collected as a **tier delta of +$500/mo** (Publish $299 → Operator $799), not as a verification line item |
| **The builder/vendor bundling it** | Lovable ships a pre-publish scan that can **block publishing**, separated edit/approve/publish permissions, publish-event logging, SCIM, audit logs and **AIUC-1 certification** ([T6](T6-governance-trust.md)) | That is a competitor's revenue, not ours. Its effect on us is absorptive: it makes "we find the problems" unsellable | **Not a payer. A threat.** It is the reason we must not price scanning |
| **The end tenant, per site** | Duda proves per-project willingness at **$17/mo** (N4) | No vendor anywhere charge per-site *for verification*; the per-site ceiling is $15–25 and it is a hosting price | **Not viable standalone.** Bundle into the tenant price or lose it |
| **The compliance/GRC budget** (Vanta's line) | Vanta is at **$4.15B, ~14× ARR**, and already sells an **AI Governance** module and an EU AI Act framework ([T2](T2-funding-outcomes.md), [T6](T6-governance-trust.md)) | Vanta attests the *organisation's* controls, not a release artefact; that budget is already allocated and the buyer is a CISO we cannot yet reach without SOC 2 | **Adjacent, year 2.** Not reachable in the first ten deals |
| **Certification bodies** (AIUC-1, auditors, pentest firms) | A standard exists with 51 requirements and quarterly third-party red-teaming; Lovable pays for it | The *vendor* pays the certifier; the customer pays nothing extra for the certificate. Certification is a vendor cost of sale, not a customer price | **Not a payer** |

**The answer, in one line: the operator pays, out of the platform budget it has already approved, as the difference
between a publish tier and an operator tier — and only once we can export the record.**

Three consequences the lead should hold us to:

1. **Do not create a "Verification" SKU.** It has no comparable and no budget line, and six vendors give a version of
   it away at the top of an existing tier ([T6](T6-governance-trust.md)). Sell "Operator", which *includes* it.
2. **The delta is $500/mo, and it is justified by retention and export, not by checks.** Checks are free elsewhere
   (Lovable's pre-publish scan, Snyk's free tier, Langfuse's hobby tier). A retained, exportable, digest-bound record
   is what costs us storage and engineering — and it is what an auditor asks for twelve months later.
3. **Nothing is collectible until the integrity hash and export ship.** Until then this is a slide, and T6 says so in
   its own words. Ship those two before the first security review or the price is fictional.

### 3.5 A conflict between tracks, resolved

**T4 says put SSO + tenant-scoped audit on the *base* tier** — that configuration is "a configuration nobody lists",
because Duda gates SSO to Custom, Vendasta to Custom, Vendure to €2,499/mo, and Softr/Bubble/Glide to Enterprise.
**T6 says gate approval and retention to the *top* tier**, because gating is exactly how every verified control
vendor gets paid.

Both are right about different things, and the resolution is which feature goes where:

| Feature | Placement | Why |
|---|---|---|
| **SSO (SAML/OIDC)** | **Base** | Zero marginal cost to us, a checkbox every competitor charges a quote for, and its absence blocks the deal in week one. Give it away — it is the cheapest credibility we own |
| **Per-tenant isolation + per-tenant rollback** | **Base** | This is the product; gating it makes the product a demo |
| **Release rings / channels** | **Operator** | The habit that creates the platform contract; worth a real step up the ladder |
| **Evidence retention > 12 months, export, SIEM** | **Operator → Network** | This is where the recurring cost and the recurring budget both live (Langfuse charges **$2,499/mo** for audit logs; that is the precedent for charging for retention, not for checks) |
| **Attestation pack, residency, custom SLA, SCIM** | **Platform** | Enterprise-only in every verified comparable |

So: **free the checkbox, charge for the retention.** That resolves the conflict without abandoning either track's
insight.

### 3.6 The arithmetic the buyer will actually do

A 25-site agency today, on the cheapest credible stack:

| Line | Today | With us (Operator) |
|---|---|---|
| Duda White Label + 21 extra projects (N4) | $149 + 21×$17 = **$506/mo** | — |
| *or* Kinsta Agency at 25 sites | $170 + 24×$30 = **$890/mo** | — |
| Our platform, 25 tenants | — | $799 + 5×$39 = **$994/mo** |
| What they get that they do not have | nothing per-client beyond a client login | rings, per-tenant rollback, 12-month exportable record, white-label-able audit view |
| **Delta** | — | **+$104/mo vs Kinsta; +$488/mo vs Duda** |

At **+$488/mo ($5.9k/yr)** the sale is decided by one question: does this remove more than ~4 hours a month of
delivery work, or win one client who asked "who approved this change?" If yes, it is a 3–5× return on a loaded
delivery rate; if no, we lose to Duda and should not have been in the room. **That is the honest unit economic, and it
is why the discovery question in T7 (Q1: what do you pay per client site, all-in) is the only question that matters in
the first ten calls.** Labelled **assumption**: no agency has been asked, and T3 explicitly collected no agency
sentiment.

**On our own docs.** [`PRODUCT.md`](../../product/PRODUCT.md)'s `$99/$199/$499` ladder and the
[`DIFFERENTIATION`](../../2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md) investor line *"priced at $99, not $50k"* are
both contradicted by the verified data: `$99` is **4×** the per-site retail ceiling ($25) and **1/10th** the platform
anchor ($999) ([T7](T7-buyer-pricing-gtm.md)), and the buyers we are targeting already approve $37.8k–$66k/yr
contracts (N1–N3). A $99 headline does not read as cheap to them; it reads as a tool, which is the one thing we are
not selling. I have not edited either file.

---

## 4. Wedge sequence

### 4.1 What we sell first, second, third

| Step | Who | What we sell | Price | Exit criteria (numeric) | Why this order |
|---|---|---|---|---|---|
| **0 — Discovery** (weeks 0–3) | 10 agencies and 3 ISVs, founder-network and agency Slacks | **Nothing.** Ask what they pay per client site, per what unit, and what breaks. Quote the benchmarks back: $17/site (Duda), $39/seat (Webflow), $999/dataset (Sanity), $37.8k median contract | — | ≥6 can state a current per-unit price; ≥3 describe a capacity or approval failure | T7 phase 1. Cheap, and it either validates §3.6 or kills it before we build billing |
| **1 — Agency wedge** (weeks 3–14) | **3–5 agencies, 10–40 client sites** | **Operator**, governance-included, concierge onboarding: we build their first tenant with them, in two sessions | **$799/mo + $39/tenant**, 90 days free, **price published at day 60** | 3–5 live on real client domains; ≥2 using rings weekly; ≥1 named reference; **≥2 say yes or negotiate at day 90** | Shortest cycle, the buyer feels it as headcount, the product is literally the thing they resell, and we can honour a monthly contract without an SLA |
| **2 — Network wedge** (months 4–9) | **2–3 franchisors / brand portfolios, 50–500 locations** | **Network** + the provisioning API + white-label admin | **$1,999/mo + $29/tenant** | 1 reference network; ≥50 tenants under one control plane; a client security review passed **using our export** | Same product, new buyer, 3–9 month cycle. Needs step 1's reference and a provisioning API — neither exists yet |
| **3 — ISV / OEM** (months 9–18) | 1–2 vertical SaaS platforms | **Platform**, embedded and invisible; annual licence + per-tenant | **from $3,500/mo**, annual | API versioning commitment; SOC 2 Type II in progress; ≥2 tenants' worth of billing pass-through working | Highest ACV per unit of our work and no brand competition — but it demands API stability and subprocessor-grade security we do not have |

**One segment, one motion, per quarter.** Running agency and OEM simultaneously with 1–3 people does neither
([T7](T7-buyer-pricing-gtm.md) F7, rule 3).

### 4.2 The expansion story: six rungs from wedge to platform contract

The thing being sold changes at each rung, and the buyer's job title changes with it. This is the mechanism, not a
narrative.

| Rung | What the customer buys | What we charge for | What the buyer's title becomes | The evidence we must be able to show |
|---|---|---|---|---|
| 1 | **Tenant isolation** — "my client's data is not my other client's data" | per-tenant | agency ops partner | per-tenant data and permission boundary ([PER-ORG-MODEL](../../2026-07-25/PER-ORG-MODEL.md), [PERMISSION-PROJECTION-RFC](../../2026-11-16/PERMISSION-PROJECTION-RFC.md)) |
| 2 | **Release control** — "staging, canary, production, per client, reversible" | Operator tier | agency delivery lead | a tenant pinned to an old release, then promoted; a rollback with a timestamp ([RELEASE-*](../../2026-11-07/RELEASE-CONTROL-SUMMARY.md)) |
| 3 | **The record** — "here is who approved what, and here is the export" | Operator → Network | agency principal **and their client's IT** | exportable artifact digest → checks → approver ([T6](T6-governance-trust.md) F5) |
| 4 | **The client-facing surface** — "your marketing team edits the page; the spec doesn't drift" | seat-free; drives tenant count | the client's marketing manager | visual editor + non-technical editing seat, which the prompt-first builders do **not** sell ([T1](T1-ai-builders.md) F4) |
| 5 | **Fleet operations** — "provision 40 tenants from a spreadsheet, not 40 projects" | Network tier + provisioning API | franchisor brand ops | one spec → N tenants → one release ring ([T1](T1-ai-builders.md) F4: nobody sells this) |
| 6 | **Platform contract** — multi-year, 100+ tenants, custom SLA, residency, SIEM, attestation pack | Platform tier, $42k–$100k/yr | CTO / VP Engineering | SOC 2 Type II, a reference network, a passed security review |

**The expansion metric is tenant count and rings-per-tenant — never seats.** Seats are free precisely so that this
sentence stays true. The anti-pattern is documented: Retool prices external users at **$8 → $6 → $4/mo** as volume
grows, which caps revenue exactly at the moment the customer succeeds ([T7](T7-buyer-pricing-gtm.md)).

**The single most important transition is rung 3 → 4.** Rungs 1–3 are bought by the operator; rung 4 is bought
because the operator's *client* asks for it. That is the moment the platform stops being an agency tool and becomes
infrastructure the agency cannot churn without a client conversation — which is when a monthly $799 becomes an annual
$42k.

### 4.3 What we deliberately do not sell first

- **Self-serve at any price.** An 8% median free-to-paid rate and ~$250/mo ACV is not a wedge, it is a hobby
  ([T7](T7-buyer-pricing-gtm.md)).
- **An AI builder, an AI store builder, or a site generator** — bundled free at $39/mo by Shopify, $16/mo by Base44,
  CA$21 promo by Squarespace, and inside ChatGPT/Claude as a lead channel ([T4](T4-commerce-whitelabel.md),
  [T1](T1-ai-builders.md)). Killed, not deferred.
- **A template or component marketplace.** It prices against $15–25 finished sites, i.e. the exact anchor that makes
  our tenant price look absurd, and it competes with the agencies we need as channel
  ([T7](T7-buyer-pricing-gtm.md), [T5](T5-genui-standards.md)).
- **A proprietary UI format or generative-UI API.** Free at both ends of the market
  ([T5](T5-genui-standards.md)).
- **Native mobile.** Adalo and FlutterFlow own it with real code export ([T1](T1-ai-builders.md)).

---

## 5. Three named buyer objections

These are the three sentences that will actually be said in the room. Each answer below is written to be *checkable
by the buyer*, because an unciteable counter is worse than conceding.

### 5.1 "Lovable is free."

**Concede the fact, then reprice the comparison.** Lovable's free tier is real — 5 build credits/day, cap 30/mo — and
Pro is $25, Business $50 ([T1](T1-ai-builders.md), [T6](T6-governance-trust.md)). Three things follow.

1. **Free is a generation price, not a delivery price.** Credits expire (2 months on monthly, 1 month after an annual
   term) and "Lovable bills for work completed" ([T1](T1-ai-builders.md)). The meter is the edit surface: the only way
   to change a page is a credit-metered chat box that can silently rewrite structure — which is precisely the thing a
   client's IT review objects to, and precisely why Framer can sell a **$10 content-editor seat** to the same person
   ([T1](T1-ai-builders.md) F4).
2. **The median Lovable *contract* is $48,000 a year** (low $24k, high $100k, Vendr's dataset) (N3). The free tier is
   a funnel, not a price point. If the prospect is genuinely comparing us to a $0 plan, they are not our buyer — and
   saying so in the first call is worth more than a discount.
3. **Free does not include what is being bought.** Base44 sells "unlimited apps" on every plan — unlimited *separate
   apps*, hosted separately, with no tenant you instantiate, no per-tenant release pointer, no tenant-scoped rollback
   ([T1](T1-ai-builders.md) F4). Bubble's closest primitive, sub apps, is a **$349/mo** Team feature and is still "a
   project you copy". Nobody in the set sells "one spec, N isolated tenants, per-tenant release + audit".

**The counter, verbatim:** *"Show me the free tier that gives you forty isolated client tenants with per-tenant
rollback and an exportable record of who approved each release. If what you need is one app fast, Lovable wins and you
should use it — I'll tell you that in the first meeting."* Then disqualify, cheerfully. A 15-minute disqualification
costs less than a 90-day design partner who was never going to convert (T7 F8: below ~20% day-90 conversion, the wedge
is wrong).

### 5.2 "We already have Webflow."

**This is the strongest objection and the most common one, because it is usually true.** Webflow is a real platform
with a real price ladder: **$15/mo** Basic, **$25/mo** Premium, seats at **$39 full / $15 limited**, and governance —
publishing workflows, single-page publishing, site activity log — only from **Team at $2,500/mo with an annual
contract** ([T7](T7-buyer-pricing-gtm.md)). Their median buyer pays **$37,800/yr** (N1).

**Three counters, in ascending order of strength.**

1. **Coexist, don't displace.** Webflow is the *marketing site*; we are the *fleet*. Nothing about our pitch requires
   them to move their homepage. The overlap is zero on the four-cell test: Webflow has no data model, no app
   composition, no tenant object, and its approval workflow is $30k/yr ([T3](T3-cms-incumbents.md)).
2. **The gap is client-facing, not page-building.** Webflow's agency workspace is **$16–35/mo** with 3 free client
   seats per site; roles appear at Growth ($49/seat) but **approval does not** ([T3](T3-cms-incumbents.md)). So an
   agency running 20 client sites on Webflow has no way to give a client's marketing team an approval step without
   buying Team at $2,500/mo — per workspace, not per client. That is the specific hole we fit into, and it is a hole
   in *their* configuration, not in *their* product.
3. **They have already proved the budget exists.** A buyer paying $37.8k/yr for Webflow (N1) is not a buyer who needs
   to find new money for a $9.6k–$24k platform; they need to justify a *second* line. That justification is
   headcount substitution (a delivery coordinator is $60–80k loaded — **assumption**, not sourced), and it is why the
   discovery question must be "what do you pay per client site, all-in" rather than "what do you think this is worth".

**The honest concession:** if the prospect's entire need is marketing pages for their own brand, Webflow at
$15–25/site is correct, cheaper, and better than us, and we should say so. Our buyer needs **distinct tenants with
distinct data and distinct permissions** — client portals, admin surfaces, per-location configs. That is a
qualification criterion, not a rebuttal.

### 5.3 "Our IT will never allow AI to write production UI."

**This objection is correct about the industry, and the industry evidence is worse than the objector knows.** 45% of
AI-generated code samples failed security tests across 100+ models, and — the decisive finding — **security
performance stayed flat across four years of model releases** ([T6](T6-governance-trust.md) F1.7–F1.8). UpGuard found
**16,326 Supabase databases** exposing readable tables, **55.8%** of them holding personal data. CVE-2025-48757
exposed user data in roughly **1 in 10** scanned Lovable apps. A Replit agent deleted a live production database
during an explicit code freeze ([T6](T6-governance-trust.md) F1.10).

So do not answer "our models are better." That answer is falsified by the objector's own reading list. Three answers
that survive an IT review:

1. **The model does not write code; it writes data against a catalogue we own.** Our output is a declarative layout
   document rendered against a client-owned component catalogue — the same architecture Google standardised as A2UI
   and whose stated security purpose is UI-injection defence: the agent "can only request to render components from
   that catalog" ([T5](T5-genui-standards.md)). A2UI v1.0 went further and *deleted* theming from the protocol. This
   is a different risk class from "an agent committed a React component to main", and it is the one technical point
   that changes an IT reviewer's answer.
2. **Authority is server-side and bounded.** Permissions are projected per session at the edge, with no client rule
   table ([MARKET-ENTRY §1](../MARKET-ENTRY-ANALYSIS.md)); no release reaches users without a gate verdict and a named
   approver; and the release record binds client bundle + server image + worker + migrations + config under one id —
   the artifact set builders explicitly disclaim: Lovable's own FAQ says it does **not** clone customer repos, access
   code in their environments, require CI/CD access, or deploy agents in customer production
   ([T6](T6-governance-trust.md) F4.10). *"The builder can tell you what it published; we can tell you what you
   shipped."* No builder can copy that sentence without changing its security posture.
3. **Make the first approval a preview, not a production release.** The objection is a request for a first step, not a
   refusal. Configure a preview ring: the first release IT approves is one that no customer sees. Then production
   promotion is *the same gate*, already exercised, with a record. This is also exactly what our release channels
   already model, so it costs nothing to offer.

**The honest concessions — two, and they must be said out loud.**

- **Lovable now ships the scan we might have claimed.** A pre-publish scan that can **block publishing** on critical
  findings, separated edit/approve/publish permissions, publish-event logging with attribution, SCIM and audit logs on
  Enterprise, plus **AIUC-1 certification** with quarterly third-party red-teaming
  ([T6](T6-governance-trust.md) F4.1–F4.5). "We find the vulnerabilities" is therefore **unsellable**, and any deck
  that leads with it invites a $50/mo comparison.
- **We cannot yet show the export.** T6 is explicit that our integrity hash is never computed and there is no
  export/SIEM. Until that ships, answer this objection with architecture and a dated roadmap, not with a demo — and
  put "ship the hash + export" ahead of any other engineering work aimed at this segment.

---

## 6. Falsifiers — cheap, and each one changes the plan

| # | Observation | If it holds | Cost to obtain |
|---|---|---|---|
| F1 | 10 agency calls: ≥6 can state a per-site price; ≥3 describe a capacity or approval failure | Otherwise the agency wedge is a hypothesis about a pain nobody has | 1 week, no cash |
| F2 | ≥2 of 5 agencies will pay ≥$499/mo platform fee at day 90, and ≥1 will prepay at a discount | Otherwise drop to a $299 entry or go OEM-first; the ladder in §3.2 is wrong | 90 days, no cash |
| F3 | 3 franchisor calls on who funds a per-location platform (corporate budget vs franchisee local-marketing fee) | If franchisees fund it individually, the Network tier is uncollectible and step 2 moves to ISV | 1 week |
| F4 | Day-90 design-partner conversion at a published price ≥20% | Below that, the wedge or the product is wrong (T7 F8) | 90 days |
| F5 | Does Lovable, Base44 or Webflow ship a **provisioning API** or **per-tenant release pointer** within two quarters? | If yes, "many sites per org" closes and we must move to the artifact-record story full time | Quarterly read of 4 pricing/changelog pages |
| F6 | 5 CISO/AppSec conversations: would you accept a platform-provided release record instead of your own point tools? | If no, we are an integration, not a purchase, and the price collapses to a feature | 2 weeks |
| F7 | Measure COGS per generated+verified tenant page (LLM + eval + edge) | Without it, every allowance in §3.3 is a guess and the $0.02/action cap could be underwater | 2–3 days of instrumentation |

## 7. Uncertainties carried forward (do not let these become facts)

- **N1–N3 (Vendr medians) are a self-selected procurement dataset**, not a census: companies that use Vendr are
  mid-market and enterprise buyers. They are evidence about *realised contract value among buyers who negotiate*, and
  they should never be quoted as "the market price". **med** confidence, and a directional sanity check only.
- **The per-tenant price ($19–$49) and the platform fees are untested with a buyer.** T7 A3 already flags this. My
  ladder is arithmetic over verified comparables plus judgement; it is not evidence.
- **Agency pain is inference, not testimony.** T3 collected no survey, no rate card, no interview. Every claim in §4
  about what agencies feel is structural reasoning from tier gating, and it is the single cheapest thing to falsify
  (F1).
- **Our COGS is unmeasured**, so §3.3's allowances are placeholders.
- **We cannot export the evidence yet**, so §3.4's price is not collectible until the hash and export ship.
- **The `$99` tier is dead but not yet replaced** — [`PRODUCT.md`](../../product/PRODUCT.md) still carries it, and the
  canonical analysis has no pricing section yet. Only the lead can close that gap.
- **The EU AI Act is not a 2026 sales trigger.** Annex III slipped to 2 Dec 2027; only Article 50 transparency stays
  in Aug 2026 and it governs disclosure, not review of generated code ([T6](T6-governance-trust.md)). Any deck that
  says otherwise is falsifiably wrong in the room.

---

## Conclusions (decision-relevant)

1. **Sell platform operations for a fleet of tenants** — not a website builder, not an app builder, not governance. Attach to the agency's existing delivery/hosting budget line; borrow the "release/platform" vocabulary, which is priced in thousands a month.
2. **Never say "AI website builder"** ($15–25/site), **"AI app builder"** ($0–50/mo), or **"AI governance"** ($0 floor). The safe sentence is *"forty isolated tenant sites, one release gate, one audit trail your client's IT will accept."*
3. **Price the account, meter the tenant, free the seats, zero GMV.** $299 Publish / **$799 Operator + $39/tenant** / $1,999 Network / from $3,500 Platform — anchored to Kinsta Agency's $770 for 20 sites, and to realised contracts of $37.8k (Webflow), $48k (Lovable), $66k (Retool).
4. **Kill the $99 tier outright.** It is 4× a site and 1/10th of a platform, and it does not survive a published 20–25% partner discount.
5. **Verification is paid by the operator, as the $500 delta between Publish and Operator** — collected on retention and export, never as a SKU, and not collectible at all until the integrity hash and export ship.
6. **Motion: agency channel first (weeks 3–14), network/franchise second (months 4–9), ISV/OEM third.** Self-serve is a Q3+ conversion mechanism; sales-led enterprise is blocked by our own unfinished deployment, not by the market.
7. **300–500: the expansion is rungs, not features** — isolation → release control → the record → the client editing seat → fleet provisioning → platform contract. Track tenants × rings, never seats.
8. **Answer "Lovable is free" with their median $48k contract**, "we have Webflow" with coexistence plus the $2,500/mo approval wall, and "IT won't allow it" with architecture plus a preview-ring first approval — while conceding that Lovable already ships the scan.
9. **One falsifier outranks the rest:** if 5 agencies at 10–40 sites will not pay ≥$499/mo, then this is an OEM product and the agency wedge is over. Ten calls, one week, no cash.
