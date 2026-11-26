# Market analysis — where to sell what exists

> **SUPERSEDED, same day (2026-11-21).** The owner rejected this framing: the agency buyer is retired, and
> **attestation is internal release engineering — not a feature, not a differentiator, never customer-facing**
> ([D6/D7](DECISIONS-AND-SCOPE.md)). Everything below that treats the record/verifier as a wedge (§1, §3.3, §4.4, §8) is
> **void** and must not be quoted. Keep this file for its **price and channel evidence only** (Duda/Kinsta parity
> arithmetic, AWS marketplace fees, BYOC price shapes); the strategy lives in [PLATFORM-PLAY.md](PLATFORM-PLAY.md).

**Status:** pass 2, decision-oriented · **Date:** 2026-11-21 · **Supersedes:** the pricing and motion sections of
[`MARKET-ENTRY-ANALYSIS.md`](../2026-11-20/MARKET-ENTRY-ANALYSIS.md) §6–§8 · **Operates under:** [D1](DECISIONS-AND-SCOPE.md)
(OSS core + managed single-tenant; hosted multi-tenant dropped).

**The question this answers:** not "what category are we in" (pass 1 did that) but *where does the money already sit,
who signs, through whom, at what price, and which venue produces the first ten invoices.* Pass 1 was 2,400 lines about
competitors and zero lines about buyers. This pass is narrower and harder: five price/budget tracks
([V1](research/V1-byoc-managed-single-tenant.md)…[V5](research/V5-competitive-set.md)), every number read off a live page
on 2026-11-21, and an explicit list of what is still assumption.

> **Method caveat, stated up front.** Web *search discovery* was unavailable for this entire pass (Firecrawl keyless
> tier exhausted, HTTP 429, ~20 h retry). Everything here comes from **direct fetches of known URLs** plus the
> 2026-11-20 corpus where marked *inherited*. Consequence: the vendor set is biased toward companies whose URLs were
> already known. Absence of a competitor below is not evidence of absence. There were also **no buyer interviews** —
> the demand side is still inference, and §7 is the test that replaces it.

---

## 0. The answer in one page

**Sell the fleet to the party that must answer for it — and reach that party through the studio that builds it.**

1. **Buyer:** the operator of a **50–500-site estate, ideally 200–500**, that has to justify what was published to
   someone who does not trust them — a client's IT reviewer, an auditor, a regulator, a franchisor. Not "an agency",
   not "a developer". Below ~200 sites we are the expensive option (§3.1); above ~300 we are the cheaper one.
2. **The budget already exists, in a line they already pay:** web/DX platform contracts clear $38k–$81k/yr at the
   median ([Vendr medians](research/V3-buyer-segments-budgets.md): Webflow $37,800, Sitecore $60,944, Optimizely
   $81,447), and a 100-site agency already spends **$21k–$59k/yr** on white-label hosting
   ([Duda](https://www.duda.co/pricing) $149/mo + $17/site; [Kinsta](https://kinsta.com/pricing/) $255/mo + $30/site).
   Our price is a **reallocation, not a new budget line** — which is the only way a $36k deal closes without a CFO.
3. **Channel:** the 2–3 boutique studios/SIs that already deliver those estates, at 20% referral (the published
   analogue is [Netlify's partner programme](https://www.netlify.com/partners/): 20% for 12–24 months). They bring the
   relationship, the implementation hours and the trust; we bring the control plane.
4. **Price:** **Fleet-150 at $30,000 + 20% support = $36,000/yr** as the default; $12k for 50 sites; $72k for 500.
   Overage at **$180/site/yr**, deliberately *below* the incumbent's per-site price ($204–$214 at Duda, $360 at Kinsta)
   so that per-site arithmetic favours us as the fleet grows. Never per-tenant-only, never $99/mo.
5. **Venue:** trigger-based direct outbound plus partner referrals, transacted through **AWS Marketplace private
   offer at 3%** once the deal exists ([AWS fee schedule](https://docs.aws.amazon.com/marketplace/latest/userguide/listing-fees.html)).
   Marketplaces are a **payment rail, not a lead source**: 61% of ISVs say provider referral volume is too low to
   matter ([Tackle 2026](https://state-of-cloud-gtm-report-2026.tackle.io/)).
6. **The number that matters:** **seven Fleet-150 customers = $252k ARR** (or four Fleet-500 at $288k). Nothing in this
   document requires a thousand customers, a marketplace listing at launch, or a booth. It requires seven buyers who
   already lose something when they cannot prove what shipped.

**The two findings that change the plan**

- **The parity trap.** At 100 sites Duda costs ~$21.4k/yr *including hosting, editor, support and client accounts*
  ([V3 §1.1](research/V3-buyer-segments-budgets.md)). We do not sell hosting ([D1](DECISIONS-AND-SCOPE.md)). So we cannot
  win an agency on price, and a site-count-based agency pitch is a losing comparison. We win only where the buyer's
  *client* refuses the Duda answer — i.e. where the record is the deliverable.
- **The category gap is real and unrequested.** No vendor attests **a delivered website**: SLSA/Kosli/Chainloop attest
  artifacts and deployments ([SLSA provenance](https://slsa.dev/spec/v1.1/provenance), [Kosli](https://www.kosli.com/pricing/)),
  Vercel and Cloudflare shift traffic and roll back but export no signed statement, and Duda has no release gate at all
  ([V5 §1](research/V5-competitive-set.md)). That is genuine unclaimed territory — and it is also a category nobody has
  asked for yet. It must ride in on a purchase that already happens (hosting/DXP renewal), not lead the pitch.

---

## 1. What is actually for sale today (code-verified, 2026-11-21)

Docs are claims; code is truth. Re-checked in this checkout:

| Capability | State | What it means commercially |
|---|---|---|
| 22 server domains (`packages/server/src/domains/`) | real | Breadth to demo; not breadth to sell (§8) |
| Tenant provisioning: directory → IdP org → grant → eval credential → invite, resumable, idempotent, refuses out-of-order | real, tested | The "one tenant per client" story is demonstrable |
| Per-session permission projection, server-side, `no_access` fallback | real | The client's admin can be given a safe subset — the handover story |
| Release control: records, per-tenant pointers, channels/rings, rollback, migration policy | real, tested | A fleet can be promoted one tenant at a time |
| Eval gate (`pass`/`block`/`unverified`/`missing`); rollout refuses blocked tenants | real | "An unverified build cannot ship" is true in code |
| Release attestation: in-toto/SLSA statements, DSSE/Ed25519 via Vault, per-org hash chain, JSONL export at `GET /api/releases/:id/record` | real, 45 tests | The export exists **today** — this is the sellable differentiator |
| Independent verifier | **not built** (RFC only) | A third party cannot check the bundle without our code — do **not** claim it |
| Custom domains / TLS per tenant | **not built** — tenancy resolves from the **subdomain label** (`packages/workers/src/resolve-slug.ts`) | **Hard blocker:** clients' own domains are the whole point for every segment in §2 |
| Data isolation | shared Postgres, `org_id` scoping, **no RLS**, no schema/DB per tenant | Say "logical isolation, checked in application code" — never "isolated database" |
| Packaging | kustomize only; **no Helm chart** | Blocks AWS Marketplace container path (EKS add-on requires Helm) and most self-host buyers |
| Billing / metering / licence enforcement | **none** | Cannot invoice a subscription; sell an invoice, not a meter |
| SOC 2 / ISO 27001 / pen test | not in repo | Blocks procurement at every $36k+ buyer |

**The honest sales sentence today:** *"We provision a tenant per client, project permissions per session, and ship only
through a gate that refuses an unverified build — and we hand you the signed record of what was released."* That is
defensible. Everything else (§1 rows 7–12) is a reason a deal stalls, and selling ahead of them burns the reference.

---

## 2. The five budgets that already exist

Counts are sourced and dated; price anchors are list prices read on 2026-11-21; "incumbent" is what the buyer would
have to stop paying to fund us.

| Segment | Size (year, geography) | Fleet | Budget line that exists | Incumbent | Price anchor | Cycle | Evidence |
|---|---|---|---|---|---|---|---|
| **A. Studios/agencies** | 160,807 US web-design businesses (2026); **~3,216** with 100+ client sites* ([IBISWorld](https://www.ibisworld.com/united-states/number-of-businesses/web-design-services/4586/)) | 20–200 | Hosting + white-label | Duda, Kinsta, WP Engine | **$21.4k–$58.5k/yr at 100–200 sites** | weeks | High on adoption, low on WTP |
| **B. Multi-brand / franchise** | 845,000 US franchise establishments (2026) ([IFA](https://www.franchise.org/franchising-economic-outlook/)); 828 FDD brands; ~2,296 implied; **~1,492 with 20+ units*** | 20–5,000 | Local marketing fund, 3.5% of gross sales → a 100-unit brand controls **$2.36M/yr*** | Uberall, Yext, SOCi (local pages + listings), Sitecore | per-location, **quote-only** ([Uberall](https://uberall.com/en/pricing)) | 3–9 mo | Budget proven, software price opaque |
| **C. Enterprise multi-site / regulated** | not measured — proxy: Sitecore/Optimizely buyers | 20–500 | Web/DX platform | Sitecore, Optimizely, AEM | **$60,944 / $81,447 median** ([Vendr](https://www.vendr.com/marketplace/sitecore)) | 3–9 mo | Strong on price, weak on access |
| **D. Vertical SaaS (OEM)** | 111,244 worldwide, 34,964 US (Feb 2026) ([Tracxn](https://tracxn.com/d/sectors/vertical-saas/__lBgpM-wMjFEil4mU-rLN7aipI6z-10MznvPZNS2l9UI/companies)) | 100–10,000 portals | Infra/tooling | Retool, Duda for SaaS | **$66,000 median** ([Vendr](https://www.vendr.com/marketplace/retool)) | 2–6 mo | Medium; build-vs-buy risk |
| **E. Public sector** | 91,438 local governments (2025), 5,760 Title IV institutions, 6,100 hospitals | 20–1,000 microsites | DXP + accessibility compliance | Sitecore, AEM, in-house | AEM first year **$150k–$350k** (secondary) | 9–18 mo | Strong on budget, wrong cycle |

\* assumption, expanded in [V3 §8](research/V3-buyer-segments-budgets.md). Segment C has no measured count; it is the
budget line, not a population, and is included because it is where the price anchor is strongest.

**Bottom-up sizes** (all from [V3 §6](research/V3-buyer-segments-budgets.md), 3% three-year penetration):

| Segment | Serviceable orgs | × price | SAM | 3-yr SOM |
|---|---|---|---|---|
| A. Agencies 100+ sites | 3,216 | $30,000 | $96.5M | $2.9M |
| D. Vertical SaaS | 1,669 | $40,000 | $66.8M | $2.0M |
| B. Franchise 20+ units | 1,492 | $40,000 | $59.7M | $1.8M |
| E. Public sector | 10,330 | $40,000 | $413M | $0.84M (0.2%) |

Read these as *shape*, not forecast: the SAM says every candidate is big enough that the constraint is never market size.
It is proof burden (§3) and reach (§5).

---

## 3. Three findings that decide the entry

### 3.1 The parity trap: agencies can buy Duda, and Duda includes the hosting

At 100 sites: Duda White Label **$1,781/mo ≈ $21.4k/yr**; Kinsta Agency **$2,250/mo ≈ $27.0k/yr**. At 200 sites:
**$41.8k–$58.5k/yr** ([V3 §1.1](research/V3-buyer-segments-budgets.md)). Those numbers include hosting, the editor,
unlimited client accounts, support and a 99.5% uptime guarantee ([Duda pricing](https://www.duda.co/pricing)).

We sell no hosting under [D1](DECISIONS-AND-SCOPE.md). Charge $36k and the agency pays $36k **plus** cloud
infrastructure **plus** the operational burden — for a platform whose marginal site price they will compare to
**$168–$204/yr**. That deal dies in the second meeting.

**Except at scale, where the arithmetic inverts — and this is the useful part.** Duda's total grows linearly with sites:
50 sites ≈ $11.2k/yr, 100 ≈ $21.4k, 200 ≈ $41.8k, **500 ≈ $103k** ($149/mo + $17/site, arithmetic over published list).
Fleet-500 at $72k is therefore **30% cheaper than Duda** at 500 sites and roughly 59% cheaper than Kinsta's
$175.9k at the same size, while including the record. So the ideal first customer is a **200–500-site estate**, and the
Fleet-150 tier is a *premium* of ~$14k/yr over Duda at 100 sites that only the record can justify.

What survives: **agencies whose clients are enterprises or regulated bodies**, where the client's IT will not accept
"it's on Duda" and the agency loses the account at review. There the record is not a feature, it is the reason the
agency keeps the client. This is a smaller, sharper segment than "agencies with 100+ sites" — and it is the one the
pass-1 experiment (E2: "ask them to produce the questionnaire their client demanded") was already pointing at.

### 3.2 Managed single-tenant is a real market, priced opaquely, and bought for residency — not cost

Ten vendors sell "run it in your cloud, we operate it" in 2025–26: Aiven, ClickHouse, Redpanda, Zilliz, Qdrant, Grafana,
Astronomer, Red Hat (OSD CCS), Fivetran, ServiceNow ([V1 §1](research/V1-byoc-managed-single-tenant.md)). Published
rate cards are the exception: **Astronomer's dedicated single-tenant cluster lists at $2.40/hr ≈ $21k/yr** before
deployments and workers. The recurring commercial shape is **annual commitment + a support tier**, not per-tenant
metering; Aiven requires both, plus the customer pays their cloud bill directly.

Why buyers do it ([BARC *Data Sovereignty 2026*](https://barc.com/news/data-sovereignty-2026-survey/), n=320):
legal requirements **61%**, dependency on public cloud **46%**, repatriation initiatives 8%→16%. And the binding
constraint is not money: **44% lack personnel**, only **10% have a dedicated budget**. That last number is the reason
a managed service (we operate it) beats a licence (they operate it) for the buyers we can reach.

**Implication for packaging:** BYOC is sold as a **named annual platform fee + support**, low-to-mid five figures,
invoiced — exactly the shape §6 prices. It is *not* sold as a per-tenant subscription, and the absence of any public
per-tenant BYOC price is the market telling us not to invent one.

### 3.3 The differentiator is real, unclaimed — and unrequested

Every release-evidence vendor attests a **build artifact**: SLSA provenance's subject is the set of artifacts a build
produced ([slsa.dev](https://slsa.dev/spec/v1.1/provenance)); Kosli is the most delivery-adjacent and records production
deployments including unauthorised ones, on-prem or managed single-tenant, but its subject is still an environment
change ([Kosli pricing](https://www.kosli.com/pricing/)); Chainloop ships OSS evidence with BYOC and air-gapped options
([Chainloop](https://chainloop.dev/pricing/)). Platforms that actually serve sites — Vercel, Cloudflare, Framer, Duda —
ship traffic shifting, rollback and (at Enterprise) audit logs, and **no signed, exportable per-release statement**
([Vercel rolling releases](https://vercel.com/docs/rolling-releases), [V5 §1](research/V5-competitive-set.md)).

So "the record that proves what was published on a client's domain, checkable without our code" is unclaimed. Two
honest caveats: the verifier that makes "checkable without our code" true **does not exist yet**, and no buyer has been
observed asking for this artifact for a *website*. The category must be sold as the answer to an existing question
("prove what changed, and who approved it") rather than as a new category.

---

## 4. Recommendation: buyer, channel, trigger, price

### 4.1 The entry

**Buyer:** an operator running **50–500 client/brand sites** (sweet spot 200–500, where the arithmetic beats Duda) who
must answer to a third party. Concretely, one of:
- a studio/SI that both builds **and operates** those estates, so the client's obligation lands on the studio;
- a multi-brand operator/franchisor where the brand — not the local operator — carries publication liability;
- a mid-market company consolidating brands after M&A or a replatform.

**Channel:** 2–3 boutique studios/SIs already delivering those estates, paid **20% referral** for 12 months, then
renewals ([Netlify precedent](https://www.netlify.com/partners/)). The studio implements and owns the client
relationship; we license the control plane and operate the deployment.

**Trigger (why they buy *now*):** DXP or hosting renewal; a WordPress-fleet migration; a rebrand or M&A consolidating
sites; a client's security review; a regulatory date. Public-sector work has a dated one: the DOJ Title II rule requires
WCAG 2.1 AA for state and local government web content by **April 26, 2027** (≥50k population) and **April 26, 2028**
(smaller entities, per the April 2026 Interim Final Rule) — and it explicitly covers content a contractor publishes for
them ([ADA.gov](https://www.ada.gov/resources/2024-03-08-web-rule/)). That is a compliance clock attached to exactly the
publishing workflow we control; we do not currently ship accessibility checks, so treat it as a *timing hook*, not a
capability claim.

**Price** (reconciled from [V4](research/V4-pricing-packaging.md), with the site overage re-anchored to the market):

| | **Fleet-50** | **Fleet-150** (default) | **Fleet-500** |
|---|---|---|---|
| Licence / yr | $12,000 | **$30,000** | $72,000 |
| Support & SLA | 18% = $2,160 | 20% = $6,000 | bundled (24/7) |
| **Year-1 ACV** | **$14,160** | **$36,000** | **$72,000** |
| Sites included | 50 | 150 | 500 |
| Effective $/site/yr | $283 | $240 | **$144** |
| Deployments | 1 | 2 (prod + DR) | 3 |
| Attestation | JSONL export, 3-yr retention | + auditor read-only workspace, 7-yr | + signed bundles, custom controls |
| Support | 8×5, 4 h P1 | 8×5 + named engineer, 99.9% | 24/7, 30-min P0, 0.25 FTE |
| Overage | $180/site/yr | $180/site/yr | $180/site/yr |

The effective per-site column is the whole argument: **$283 → $240 → $144**, against Duda's **$204–$214** and Kinsta's
**$360**. With support included, the honest comparison against Duda is **+27% at 50 sites, +14% at 150, parity around
300, and −30% at 500** ($72,000 vs $102,972). We are not the cheap option below ~250 sites, and the pitch must not
pretend otherwise; the first deals are bought on the record, the later ones on arithmetic.

Why these numbers and not [V4](research/V4-pricing-packaging.md)'s $24k/$42k/$60k: those were derived top-down from the
BYOC analogy. Priced against what the buyer actually pays, the $12k licence is near Duda's $11.2k bill at 50 sites
(+27% once support is added), while $72k at 500 sites is a **30% saving** against Duda's $103k. The ladder has to make
the first step a reallocation and the last step a discount — the middle step is the only one that asks the buyer to pay
for the record.

Rules: **10/15/20% for 1/2/3-year prepay**, hard floor **$12,000** (Fleet-50, no discounts below it), partner discount
20%, one paid pilot at **$6,000** for 45 days fully credited. The $180 site overage is *not* a pricing argument — it is
marginally above Duda's $168 annual extra-site rate and below its $204 monthly-billed rate, while Kinsta charges $360 —
so site-level pricing is a wash and the fleet fee is the product.

### 4.2 Why not the other four

| Not chosen | Why |
|---|---|
| **Agencies as the buyer** (the pass-1 recommendation) | Parity trap (§3.1): they compare to $21.4k including hosting. They are a channel, not a buyer. |
| **Franchise local marketing as entry** | The incumbent bundle includes listings/reviews across 200+ directories and is SOC 2 Type II ([Uberall](https://uberall.com/en/pricing)); replacing it means matching listings parity. Keep as segment #2, enter through local *pages*, not listings. |
| **Public sector direct** | Budget is real (AEM first year $150k–$350k) and the 2027 deadline is real, but a 9–18-month procurement with no SOC 2 is not a first-revenue path. Enter as the *studio's* client instead. |
| **Vertical SaaS OEM** | Highest ACV per unit of work and the buyer speaks our language, but requires API stability, SOC 2 and a reference. Year 2, after two named customers. |

### 4.3 What would make this wrong

- If 10 studio conversations produce **fewer than 3** stories of a client demanding evidence or control, the buyer is
  not who §4.1 says and the record is a feature, not a purchase.
- If studios will not refer at 20%, the channel multiplier disappears; the model becomes direct-only, and the plan
  changes from "7 deals, some sourced by partners" to "7 deals you source yourself" — which is a sequencing problem,
  not a pricing one.
- If the first three buyers all demand we host (rather than run it in their cloud), [D1](DECISIONS-AND-SCOPE.md) is
  wrong for this segment and must be re-opened explicitly — see §8.

### 4.4 The sentence to use, and the four to avoid

**Use:** *"We run your client sites as one fleet, and every release comes with a signed record your client's IT can
check without calling us."* Every clause is either built (fleet, release, export) or a stated roadmap item (the
verifier) — say which is which when asked.

**Avoid**, because each one drags us into a comparison we lose on price or credibility: "AI website builder" (invites
$25/mo), "AI governance" (Vanta's category), "headless CMS" (invites Directus at $89/mo), and "self-hosted platform"
(invites "we'll just run the free OSS stack"). We are not cheaper than free and not a CMS; we are the party that can
prove what shipped.

---

## 5. Where, literally: the channel scoreboard

Ranked for a 1–3 person team selling $12k–$72k to technical buyers. Costs are 2026-11-21 list prices.

| # | Channel | Cost to start | Time to first deal | Verdict |
|---|---|---|---|---|
| 1 | **Trigger-based direct outbound** — 40 named accounts, 10 conversations/week | $0 | 3–8 weeks | **Do first.** Only channel that produces learning and revenue in the same quarter |
| 2 | **2–3 studio/SI partners at 20% referral** | Demo tenant + 2-day enablement (~1 week) | 8–20 weeks | **Do first.** Converts one relationship into N estates |
| 3 | **AWS Marketplace private offer (3% <$1M)** | $0 to list; **Helm chart + ECR + scan ≈ 2–5 eng-weeks** | 6–16 weeks, after a deal exists | **Do second.** Procurement rail, not discovery: committed-spend drawdown is why buyers ask ([AWS](https://docs.aws.amazon.com/marketplace/latest/buyerguide/multi-product-solutions-buyer-faq.html)) |
| 4 | **OSS + Helm + docs + a talk** (platformengineering.org 320k members / 25k Slack; PlatformCon CFP; local meetups) | Helm chart is needed anyway; talks ~$0 | 3–9 months | **Do the cheap half.** No booth: KubeCon NA Silver is **$29.5k–$35.4k** |
| 5 | **Azure Marketplace** | CNAB + ACR, AKS-only | 8–20 weeks | **Defer.** MACC excludes hybrid/on-prem licences ([Microsoft](https://learn.microsoft.com/en-us/marketplace/azure-consumption-commitment-benefit)) — it buys the listing, not the drawdown |
| 6 | **Google Cloud Marketplace** | must be hosted **primarily on GCP** | — | **Skip.** A business-model change, verified at onboarding |
| 7 | **Red Hat / SUSE partner programmes** | certification + points/ARR mechanics | 6–12 months | **Skip.** Built around reselling their subscriptions; no small-vendor deal evidence |
| 8 | **Paid acquisition** | ~$4–8k/mo to learn anything (avg CPC **$5.42**, business services **$5.87** / CPL **$93.69**) | probably never | **Skip.** No keyword matches this product |

**Two channel rules that follow from the evidence.** Marketplaces are a rail: 91% of ISVs have an AWS transactable
listing and 61% still say provider referral volume is too low to matter ([Tackle 2026](https://state-of-cloud-gtm-report-2026.tackle.io/)).
And the artefact you list has to exist: AWS's EKS add-on path requires a Helm chart that passes `helm lint`/`helm template`
with every image declared in `values.yaml` ([AWS container policies](https://docs.aws.amazon.com/marketplace/latest/userguide/container-product-policies.html)) —
our kustomize-only deploy is a **GTM blocker**, not a backlog nicety.

### Account sourcing — 40 names in an afternoon

| Target | Source | Filter |
|---|---|---|
| Studios/SIs with enterprise or public clients | [Clutch](https://clutch.co/agencies) listings + the studio's own case studies | 20+ sites delivered, a regulated or public client named, no in-house platform |
| Multi-brand operators | FDD data — 828 brands / 303,139 locations ([Frandera](https://frandera.com/state-of-franchising-2025)) | 20–500 units, multi-brand or multi-country, a DXP in the job ads |
| Consolidating mid-market | press releases for rebrands/M&A in the last 12 months | 2+ brands merging onto one web estate |
| Public-sector-serving studios | state procurement portals + [ADA Title II deadline](https://www.ada.gov/resources/2024-03-08-web-rule/) | contracts with 2027 accessibility obligations |

---

## 6. The arithmetic to $250k

| Path | Customers | ACV | ARR |
|---|---|---|---|
| Fleet-150 only | 7 | $36,000 | $252k |
| Fleet-500 only | 4 | $72,000 | $288k |
| Fleet-50 only | 18 | $14,160 | $255k |
| Mixed (2×500, 2×150, 2×50) | 6 | $72k / $36k / $14.2k | $244k (and the widest operational spread) |

Sanity checks: 7 customers is **0.22%** of the 3,216 serviceable agencies and **0.47%** of the 1,492 franchise brands
with 20+ units. The plan does not depend on market share; it depends on seven conversations that go right. At a 20%
partner discount, seven referred Fleet-150 deals net $202k, which is why partner-sourced deals must be additive to
direct ones in year 1, not a substitute.

Cost to serve, stated as an assumption because no vendor publishes it: one managed single-tenant deployment is roughly
**0.05–0.1 FTE** of operations at this scale (upgrades, incident response, quarterly evidence review). Seven customers
is therefore ~0.5 FTE — consistent with a 1–3 person team, and the reason Fleet-500 is priced at $72k rather than
$50k: it buys 24/7 and a named engineer, which is a headcount decision, not a discount decision.

---

## 7. The 30-day, $0 test (this replaces the missing buyer evidence)

Two lists, ten conversations each, one decision date. The point is not to sell; it is to find out which sentence makes
a stranger lean forward.

**Cohort 1 — 10 studios/SIs** (via partner-type outreach, not a demo pitch).
**Cohort 2 — 10 operators** (franchise/multi-brand/mid-market, via the sourcing table above).

Questions, in this order — no product screens until question 5:
1. How many sites do you run for other people, on whose domains?
2. Who can publish to them today, and who approves?
3. When a client's IT or auditor asks *what changed last month and who approved it*, what do you send?
4. What does the platform underneath cost you a year, all in — hosting, licences, the person who maintains it?
5. If you had to prove, per site, exactly what was released and who signed it, what would you use? (Then show the
   export, one screen, and stop talking.)

**Pass bars, written before the first call:**
- **≥3 of 10** can produce a document they send to a client/auditor today (a spreadsheet counts), and
- **≥2 of 10** name a deal lost or delayed over control/evidence, and
- **≥2 of 10** state a current platform spend **≥$15k/yr** (roughly a 70+ site fleet), and
- **≥1 of 10** will sign a **$6,000 paid pilot** in the next 30 days.

Any two bars missed → the buyer is not who §4 says; do not build more product, re-run the segmentation with the
transcripts. All four met → stop testing and sell for two quarters.

**The question that decides the delivery model** (ask it explicitly, record the answer): *"Would you rather we run it
in your cloud account, or run it for you?"* Three answers of "run it for us" → [D1](DECISIONS-AND-SCOPE.md) needs an
amendment for this segment (single-tenant, hosted by us, one instance per customer — not multi-tenant SaaS), or the
segment is wrong.

---

## 8. What has to exist before the first invoice

Ordered by *deal-blocking power*, not by engineering taste. Each is a sales artefact.

1. **Custom domains + TLS per tenant.** Today tenancy is resolved from the subdomain label
   (`packages/workers/src/resolve-slug.ts`); no host mapping, no certificate provisioning. Every segment in §2 requires
   the client's own domain. Nothing else on this list matters until this ships.
2. **Helm chart.** Prerequisite for self-hosted buyers, for AWS Marketplace's container path, and for the
   "a stranger stands up the stack in a day" test (pass-1 [E3b](../2026-11-20/MARKET-ENTRY-ANALYSIS.md)). Kustomize-only
   means no listing and no self-serve trial.
3. **The independent verifier.** The RFC exists; the tool does not. Without it, "checkable without our code" is a claim
   we cannot make in a security review, and the record is only as good as our word.
4. **Licence invoice + a compliance artefact.** No billing domain exists. A platform fee invoiced annually needs a
   licence key or an attested seat/site count — the attestation export can double as the licence-compliance artefact,
   the same instinct as Kosli pricing on what you record and how long you keep it.
5. **A security packet:** architecture diagram, data-flow, shared-responsibility matrix, pen-test summary, SOC 2 roadmap
   with a date. Vendor precedent shows what BYOC buyers require: shared-responsibility docs, BYOVPC variants, air-gap
   notes, SOC 2/ISO alignment ([V1 §5](research/V1-byoc-managed-single-tenant.md)).
6. **Two references**, one of them a live domain with an observed rollback. That is the same item pass 1 called E1 and
   it is still open.

**Explicitly not now:** commerce depth, collab polish, per-visitor CRO, component marketplace, a public pricing page
with four tiers, a marketplace listing before the Helm chart exists, and any feature whose absence no buyer in §7 named.

---

## 9. What this analysis does not know

| Unknown | Why it matters | Cheapest way to close it |
|---|---|---|
| Whether anyone pays $36k for *this* rather than their builder's tier | The whole model | §7 cohort 2, question 4–5 |
| Agency fleet distribution (the 2% at 100+ sites is an assumption) | Moves agency SAM ~4× | Ask cohort 1 for site counts; 10 answers replace the assumption |
| Cost to serve one managed single-tenant account | Margin, and whether Fleet-50 at $12k is viable | Instrument the first pilot: hours per week, tickets per month |
| Whether "operator must answer to a third party" is a real segment or a story | Segment C has no measured count | Cohort 2 qualification: ask for the last questionnaire/audit request |
| Franchise local-pages incumbents (Uberall/Yext/SOCi) per-location pricing | Sets the ceiling for segment B | One procurement conversation, or a quote request as a 100-location brand |
| Whether EU demand is reachable from here | BYOC demand is strongest in DACH (BARC, n=320) | Defer until one US reference exists; do not run two geographies at once |

**Corrections to pass 1 carried forward:** the $799/mo + $39/tenant price assumed a hosted subscription and does not
survive [D1](DECISIONS-AND-SCOPE.md) — per-tenant pricing anchors to $168/yr and cannot fund a platform. The claim that
the product is "isolated data per tenant" is true only logically (`org_id` scoping, no RLS); an enterprise reviewer will
find that in an afternoon, so say it first. And the attestation record was described as unbuilt in the first draft of
pass 1 and corrected the next day: it is built, tested and wired — the **verifier** is what is missing.

---

## 10. Sources

- Tracks this pass: [V1 BYOC](research/V1-byoc-managed-single-tenant.md) · [V2 channels](research/V2-channels-where-to-sell.md) ·
  [V3 buyers](research/V3-buyer-segments-budgets.md) · [V4 pricing](research/V4-pricing-packaging.md) ·
  [V5 competitive set](research/V5-competitive-set.md)
- Pass 1 (inherited, 2026-11-20): [market entry](../2026-11-20/MARKET-ENTRY-ANALYSIS.md) and `research/T1–T7, S1–S3`
- Decisions this document assumes: [D1–D5](DECISIONS-AND-SCOPE.md)
- Key external pages read 2026-11-21: [Duda pricing](https://www.duda.co/pricing) · [Kinsta pricing](https://kinsta.com/pricing/) ·
  [Uberall pricing](https://uberall.com/en/pricing) · [Kosli pricing](https://www.kosli.com/pricing/) ·
  [Vendr Sitecore](https://www.vendr.com/marketplace/sitecore) · [AWS listing fees](https://docs.aws.amazon.com/marketplace/latest/userguide/listing-fees.html) ·
  [AWS container policies](https://docs.aws.amazon.com/marketplace/latest/userguide/container-product-policies.html) ·
  [BARC Data Sovereignty 2026](https://barc.com/news/data-sovereignty-2026-survey/) ·
  [ADA Title II web rule](https://www.ada.gov/resources/2024-03-08-web-rule/) ·
  [Tackle State of Cloud GTM 2026](https://state-of-cloud-gtm-report-2026.tackle.io/)
