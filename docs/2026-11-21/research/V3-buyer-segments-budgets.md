# V3 — Buyer segments, budgets and bottom-up SAM

**Date:** 2026-11-21 · **Scope:** B2B infrastructure software for running a fleet of tenant-isolated sites (own domain, admin, permission projection, gated release/rollback, exportable release attestation). Price hypothesis **USD 20k–60k/yr**, OSS core + managed single-tenant deployment.
**Method note:** web search discovery returned HTTP 429 (Firecrawl keyless monthly credits exhausted; retry ≈ 20 h). All evidence below is from **direct page fetches** on 2026-11-21; two counts (IT consulting, vertical SaaS) come from a search-result snippet and are marked `snippet`. `*` = arithmetic over sourced inputs. `†` = assumption, expanded in §8. No number below is an interview or a guess presented as a count.

## 0. Segment table

| Segment | Estimated count (year, geography) | Fleet size | Budget line | Who signs | Cycle† | Evidence strength | Fit /5 |
|---|---|---|---|---|---|---|---|
| **1. Web/digital agencies** | **160,807** US web-design businesses (2026); **~3,216** with 100+ client sites* | 20–200+ client sites | Hosting + white-label: **$11k–$59k/yr** at 50–200 sites* | Founder / Managing Partner | 1–3 mo | High on tool adoption; medium on $20k+ WTP | **4** |
| **2. Multi-brand / franchise** | **845,000** US franchise establishments (2026); **828** FDD brands (2026); **~2,296** brands implied*; **~1,492** with 20+ units† | 20–5,000 locations | Local marketing fund: **3.5%** of gross sales; 100-unit brand ≈ **$2.36M/yr** fund* | CMO / VP Brand & Marketing (franchisee council consulted) | 3–9 mo | Medium-high: budget line proven, software price opaque | **4** |
| **3. SI / IT consultancy / MSP** | **502,024** US IT-consulting enterprises (2026, snippet); **40,000** US MSPs (2019); **~29,101** web-delivery subset† | 20–500 client sites | Resold hosting / delivery margin: **$5k–$50k/yr**† | VP Delivery / CTO / Managing Partner | 2–6 mo | Low-medium: large count, weak web-specific evidence | **3** |
| **4. Vertical SaaS (OEM)** | **111,244** companies worldwide (Feb 2026); **34,964** US | 100–10,000 customer portals | Infra + internal tooling: Retool median **$66k/yr**; per-tenant analogues | CTO / VP Eng / CPO | 2–6 mo | Medium: buys point tools, may build the site layer | **3** |
| **5. Public sector / regulated** | **5,760** Title IV institutions (2024–25); **6,100** US hospitals (2026); **91,438** US local governments (2025) | 20–1,000 microsites | DXP line: Sitecore median **$60,944/yr**; AEM first-year **$150k–$350k** | CIO / VP IT + procurement; CMO for marketing sites | 9–18 mo† | Medium on counts; low on cycle for a 1–3 person team | **2** |
| **6. Platform engineering** | **3,400** Backstage organisations (2026); IDP market **$10.44B** (2026) | 10–500 internal services | Platform team: **3–5 FTE**, **$150k–$650k** build cost | Head of Platform / VP Eng | 3–9 mo | High on market; low on product fit (internal, not client sites) | **2** |

*Who signs is an inferred role for every row; no buyer interviews were conducted. Fleet ranges are segment definitions, not measured distributions; Cycle† and fit scores are judgments. Counts marked `*` embed the assumptions expanded in §1 and §8.*

**Screen:** Agencies and franchise pass all three tests (fleet, $20k–$60k budget line, identifiable signer). Vertical SaaS passes fleet and budget but carries a build-vs-buy risk. SI/MSP has the count but weak evidence of a web-platform budget line. Public sector has the budget but not a cycle a 1–3 person team can run. Platform engineering has the budget but the fleet is internal services, not client sites.

## 1. What each segment is, and how many actually clear the fleet bar

### 1.1 Web/digital agencies and studios
- **Definition:** firms that design, build, host and maintain sites for many client brands; the buyer is the agency, not the end client. Product fits the agency's delivery/hosting line and its white-label obligation.
- **Count:** **160,807** US web-design services businesses in **2026**, +2.5% vs 2025 ([IBISWorld](https://www.ibisworld.com/united-states/number-of-businesses/web-design-services/4586/), fetched 2026-11-21). This is a business count, not a count of agencies with 20+ sites.
- **Fleet distribution:** no public client-count dataset was reachable. Working bands used here: 70% <10 sites, 20% 10–49, 8% 50–99, 2% 100–200+†. That gives **~3,216** agencies at 100+ sites.
- **Revenue distribution:** not verified. Lindo gives median project **$3,850** and median retainer **$950/mo**, but not a firm-revenue distribution; US-only count is used because no UK/EU agency count was verified in this session.
- **Current spend:** at 100 sites, Duda White Label is **$149/mo + 96 × $17/mo = $1,781/mo ≈ $21.4k/yr**; Kinsta Agency 40 is **$450/mo + 60 × $30/mo = $2,250/mo ≈ $27.0k/yr**. At 200 sites the same arithmetic gives **$41.8k–$58.5k/yr** ([Duda pricing](https://www.duda.co/pricing); [Kinsta pricing](https://kinsta.com/pricing/), both fetched 2026-11-21). The price hypothesis is therefore **at parity for 100–200-site agencies**, not a premium.
- **Who signs / cycle:** founder or managing partner; 1–3 months is an inference from deal size and self-serve-to-invoice motion†.
- **Strongest evidence they buy:** 30,000+ agencies on Lindo's platform; 2,140 agency owners surveyed; median 5-page project **$3,850**, median retainer **$950/mo**, median care plan **$249/mo** ([Lindo 2026 report](https://lindo.ai/reports/web-design-agencies-united-states), published Apr 2026). Duda and Kinsta both sell explicitly to agencies with white-label/client accounts.

### 1.2 Multi-brand / franchise operators
- **Definition:** franchisors and multi-location brand owners that must publish local pages for every unit under one brand system, while franchisees fund local marketing and the brand carries the publication liability.
- **Count:** **832,521 → 845,000** US franchise establishments in **2026**; output **$907.3B → $921.4B**; employment ~**8.9M** ([IFA 2026 Economic Outlook](https://www.franchise.org/franchising-economic-outlook/), fetched 2026-11-21). **828 brands** with parsed FDDs covering **303,139 locations**, average **368 units/brand** ([Frandera State of Franchising 2025](https://frandera.com/state-of-franchising-2025), generated 2026-11-21). Implied brand count = 845,000 ÷ 368 = **~2,296**; 828 is a hard floor, not the universe. UK cross-check (snippet): **50,000+** franchised units and **£19.1B** contribution ([Barclays, Jul 2025](https://home.barclays/insights/2025/07/bpi-franchisees-economy/), citing BFA); EU counts not verified.
- **Fleet distribution:** average 368 units; the largest 20 brands run **3,000–13,559** units; a long tail runs <20. We assume 65% of implied brands have 20+ units† → **~1,492** target brands.
- **Budget line:** franchisee marketing/advertising fees average **~3.5% of gross sales** (Frandera 2025); median unit revenue **$674,416**. A 100-unit brand therefore controls **100 × $674,416 × 3.5% ≈ $2.36M/yr** of local marketing money. A $20k–$60k web-platform line is **0.85%–2.5%** of that fund. The share of that fund actually spent on web platform/licensing is not verified.
- **Who signs / cycle:** CMO or VP Brand & Marketing at the franchisor; franchisee advisory councils influence; 3–9 months is an inference†. The brand carries liability for local content, which is the product's strongest wedge.
- **Strongest evidence they buy:** the marketing fee is a mandatory, audited pass-through with a named budget owner; the brand, not the franchisee, is the liable publisher. No public per-location software price was verified in this session, so the spend estimate is the budget line, not a vendor invoice.

### 1.3 Systems integrators / IT consultancies / MSPs
- **Definition:** firms that deliver and operate web platforms for clients, often reselling hosting and bundling managed services. They buy a platform once and standardise delivery across many clients.
- **Count:** **502,024** US IT-consulting enterprises in **2026** ([IBISWorld snippet](https://www.ibisworld.com/united-states/number-of-businesses/it-consulting/1415/)); **~40,000** US MSPs, a **2019** ConnectWise estimate reported by [MSP Resources](https://www.mspresources.org/blog/how-many-msps-in-the-us-and-worldwide). We assume 5% of IT consultants and 10% of MSPs deliver web platforms† → **~29,101**.
- **Fleet distribution:** 20–500 client sites; the web-delivery subset is the relevant denominator, not the 502k headline.
- **Current spend:** they resell hosting and keep a margin; current platform cost is similar to agencies ($5k–$50k/yr), but the buyer compares against delivery labour, not list hosting†.
- **Who signs / cycle:** VP Delivery, CTO or Managing Partner; 2–6 months†. Evidence that they buy *this* category is weak: Kinsta/Duda partner programmes prove they buy hosting, not release attestation.

### 1.4 Vertical SaaS vendors (OEM)
- **Definition:** software vendors whose product needs a customer-facing site/portal per customer (e.g. property management, clinics, gyms, field service). They need per-tenant isolation and branding but sell their own vertical application.
- **Count:** **111,244** vertical-SaaS companies worldwide, **34,964** in the US, **Feb 2026** ([Tracxn](https://tracxn.com/d/sectors/vertical-saas/__lBgpM-wMjFEil4mU-rLN7aipI6z-10MznvPZNS2l9UI/companies), snippet).
- **Fleet distribution:** customer count, not site count: 100–10,000 portals. Assume 15% have 50+ customers and 10% of those will buy rather than build† → **~1,669** serviceable globally.
- **How they buy infrastructure:** per-seat/per-tenant SaaS tools and cloud primitives; Retool's median contract is **$66,000/yr** (159 purchases, low $24,800, high $152,800) ([Vendr Retool](https://www.vendr.com/marketplace/retool), 2026). Duda explicitly markets a **Vertical SaaS** white-label website builder, evidence the OEM motion exists. Current spend specifically on the per-customer site layer is not separately verified.
- **Who signs / cycle:** CTO/VP Eng/CPO; 2–6 months†. The risk is build-vs-buy: a vertical SaaS with engineering capacity may build the tenant layer, especially if the site is not the core product.

### 1.5 Public sector / regulated bodies with many microsites
- **Definition:** universities, hospital groups and government agencies that run many sub-sites (faculties, departments, clinics, programs) under one brand and procurement regime.
- **Counts:** **5,760** Title IV postsecondary institutions in **2024–25** (down from 5,819; [NCES release via Education Research Report](https://educationresearchreport.blogspot.com/2025/09/new-data-release-on-postsecondary.html)); **6,100** US hospitals in **2026**, of which **5,121** community and **3,567** community hospitals in systems ([AHA Fast Facts 2026](https://www.aha.org/statistics/fast-facts-us-hospitals)); **90,837** local governments in **2022**, **91,438** in **2025** ([US Census](https://www.census.gov/library/publications/2026/econ/govtorg2225.html)).
- **Fleet distribution:** 20–1,000 microsites; the addressable subset is central IT/marketing units with a DXP, not every department.
- **Budget line:** DXP contracts already clear the price band — Sitecore median **$60,944/yr**; AEM first-year **$150k–$350k** (Vendr 2026, below). Procurement is the constraint: competitive solicitation, security review, accessibility and data-residency requirements; 9–18 months is an inference†.
- **Who signs:** CIO/VP IT with procurement; CMO/VP Communications for marketing microsites. Evidence they buy DXP is strong; evidence they will buy a new OSS-based platform from a 1–3 person vendor is weak.

### 1.6 Platform engineering teams inside mid-market/enterprise
- **Definition:** internal platform teams that build a developer portal/IDP for their own engineers. They buy release control, RBAC and audit — but for **internal services**, not client-facing tenant sites.
- **Market:** **$10.44B in 2026 → $31.57B by 2031**, 24.77% CAGR ([Mordor Intelligence](https://www.mordorintelligence.com/industry-reports/platform-engineering-and-internal-developer-platform-idp-market)); **80%** of large software organisations on track to run formal platform teams by 2026, up from **45%** in 2023; **3,400** organisations on Backstage, **89%** developer-portal share.
- **Budget:** a production-grade platform needs **3–5 FTE for up to 18 months**, **$150k–$650k** in labour before tooling (Mordor 2026). They buy Backstage/Port/Humanitec, not a website fleet platform.
- **Who signs / cycle:** Head of Platform/VP Eng; 3–9 months†. Fit is low because the product's unit (tenant site with public domain) is not the IDP unit (internal service/environment).

## 2. Budget owner and typical annual budget in a 50–500 person org

| Line item | Observed annual spend | Who owns it | Source |
|---|---|---|---|
| Web/DX platform | **$37,800** median (Webflow); **$60,944** (Sitecore); **$81,447** (Optimizely) | CMO / VP Marketing / Head of Digital; CIO in regulated firms | Vendr 2026 |
| Hosting / white-label at 50–200 sites | **$11k–$59k/yr** for Duda/Kinsta configurations | Head of Delivery / ops | Duda, Kinsta 2026 |
| Internal tools / OEM app layer | **$66,000** median (Retool) | CTO / VP Eng | Vendr 2026 |
| Compliance evidence | no verified standalone price | CISO / CIO, bundled into platform or audit tool | not verified |

**Reading:** a $20k–$60k web-platform line is **inside the observed range of a single Webflow/Sitecore contract** in a 50–500 person org. It does not require a new budget category; it requires reallocating the existing web/DX or hosting line. The CFO is only pulled in above ~$50k or multi-year†.

## 3. Pricing anchors buyers will compare to

| Anchor | Annual contract value | Source / caveat |
|---|---|---|
| Webflow | median **$37,800**; 135 purchases; $10,000–$81,540 | [Vendr](https://www.vendr.com/marketplace/webflow), 2026 |
| Sitecore | median **$60,944**; $8,687–$396,007; typical first year **$75k–$250k** | [Vendr](https://www.vendr.com/marketplace/sitecore), 2026 |
| Optimizely | median **$81,447**; 126 purchases; $26,460–$261,075; Content Cloud list **$40k–$60k** small, **$150k–$300k** enterprise | [Vendr](https://www.vendr.com/marketplace/optimizely), 2026 |
| Adobe Experience Manager | list **$80k–$200k** mid-market; contract minimum **$60k–$80k**; first year **$150k–$350k** | Vendr Optimizely comparison table, 2026 (secondary) |
| Retool | median **$66,000**; $24,800–$152,800 | [Vendr](https://www.vendr.com/marketplace/retool), 2026 |
| Duda White Label | **$199/mo** monthly, **$149/mo** annual; 4 core projects; extra project **$17/mo or $168/yr** | [Duda](https://www.duda.co/pricing), 2026 |
| Kinsta Agency | **$340/mo** for 20 installs (Agency 20, monthly list); **$255/mo** annual; extra site **$30/mo** | [Kinsta](https://kinsta.com/pricing/), 2026 (Black Friday promo live) |

**Caveat:** Vendr labels the headline “Avg Contract Value” but its text says “median buyer pays”; this doc uses the text's median. The Sitecore range includes small and very large deployments, so the median is a better central estimate than the mean.

**Implication:** the buyer's mental anchor is not $99/mo; it is **$38k–$81k for a web/DX platform** and **$17–$30 per site per month for hosting**. A $20k–$60k price is defensible only when it replaces hosting + white-label + release labour, not when it is compared with a single site plan.

## 4. Do agencies mark up or resell platform costs?

- **Yes, structurally.** Duda White Label lets an agency present the editor, multi-site dashboard, preview pages and platform emails **under its own brand**, with unlimited client accounts ([Duda pricing/FAQ](https://www.duda.co/pricing), 2026).
- Kinsta's Agency plan includes **unbranded WordPress admin**, up to **$10,000** in hosting credits, a free agency site and directory listing ([Kinsta](https://kinsta.com/pricing/), 2026). That is wholesale-for-resale packaging.
- Duda's Agency plan is **$69/mo** vs White Label **$199/mo**; the delta is the right to resell/brand. Additional projects are **$17/mo**.
- **Markup percentage is not published.** The resale structure is verified; the actual agency markup over platform cost is an assumption (commonly described as a bundle, not a line-item pass-through)†.

## 5. Build-vs-buy for internal platforms: what the 2025–2026 evidence actually says

- **Port 2025 State of Internal Developer Portals:** **53%** of respondents use Backstage, Port or both; **75%** of developers lose **6–15 hours/week** to tool sprawl; average **7.4 tools**; **78%** wait a day or more for SRE/DevOps help. **Sample size is not disclosed** ([Port](https://www.port.io/state-of-internal-developer-portals), 2025 report).
- **Humanitec 2023 DevOps Benchmarking Study:** top-performing platform teams use **open source + vendor tools (38.8%)** or **open source only (41.8%)**; only low performers built their IDP entirely themselves. **Sample size not disclosed; 2023, not 2025–26** ([Humanitec](https://humanitec.com/blog/build-vs-buy-internal-developer-platform-for-enterprise)).
- **Mordor 2026:** **80%** of large software organisations on track for formal platform teams by 2026 (from **45%** in 2023); platform build needs **3–5 FTE for up to 18 months**.
- **Bottom line:** the direction is “assemble, don't build from scratch,” but **no 2025–26 survey with a published n was reachable** in this session. Do not quote a precise build-vs-buy split without the missing n.

## 6. Bottom-up SAM arithmetic for the top 3

All formulas use sourced counts and explicitly labelled penetration assumptions. `SAM` here = organisations that clear the fleet/budget bar × price; `SOM` = 3-year obtainable share × price. **Ranking is by 3-year SOM, not by fit score** (fit is in the table).

### 6.1 Agencies (rank 1)
- TAM (all US web-design businesses): **160,807 × $30,000 = $4.82B** — not a real SAM, shown only to bound the count.
- Serviceable (100+ client sites): **160,807 × 2% = 3,216** agencies.
- **SAM = 3,216 × $30,000 = $96.5M.**
- **SOM (3% penetration) = 3,216 × 3% × $30,000 = 96 × $30,000 = $2.9M ARR.**
- Upside (5%): **161 × $30,000 = $4.8M ARR.**
- Price justification: at 100–200 sites the agency already pays **$21k–$59k/yr** for Duda/Kinsta-class hosting, so $30k is a reallocation, not a new line.

### 6.2 Vertical SaaS / OEM (rank 2)
- Global vendor count: **111,244** (Tracxn, Feb 2026).
- With 50+ customers: **111,244 × 15% = 16,687**.
- Will buy rather than build: **16,687 × 10% = 1,669** serviceable vendors.
- **SAM = 1,669 × $40,000 = $66.8M.**
- **SOM (3%) = 1,669 × 3% × $40,000 = 50 × $40,000 = $2.0M ARR.**
- US-only cross-check: **34,964 × 15% × 10% = 524** vendors; SAM **$21.0M**; SOM (3%) **$0.63M**.

### 6.3 Franchise (rank 3)
- Implied brands: **845,000 establishments ÷ 368 units/brand = 2,296**.
- With 20+ units: **2,296 × 65% = 1,492** brands.
- **SAM = 1,492 × $40,000 = $59.7M.**
- **SOM (3%) = 1,492 × 3% × $40,000 = 45 × $40,000 = $1.8M ARR.**
- Budget proof: 100-unit brand at median unit revenue **$674,416** and **3.5%** marketing fee controls **$2.36M/yr**; a $40k platform is **1.7%** of that fund.

### 6.4 Why the other three are not top 3
- **SI/MSP:** 29,101 web-delivery firms × 20% serviceable = **5,820**; × 1% penetration = **58** customers; × $30,000 = **$1.74M** — below franchise, and the 5%/10% web-delivery split is the weakest count in this file.
- **Public sector:** 103,298 entities × 10% with a real microsite fleet = **10,330**; × 0.2% penetration = **21** customers; × $40,000 = **$0.84M** — the 9–18 month cycle makes 0.2% optimistic for a 1–3 person team.
- **Platform engineering:** 3,400 Backstage organisations (a floor) × 0.5% = **17** customers; × $40,000 = **$0.68M** — and the product would be used for the wrong unit (internal services, not tenant sites).

## 7. Claims table

| # | Claim | Source | Date/access |
|---|---|---|---|
| 1 | 160,807 US web-design businesses in 2026, +2.5% vs 2025 | https://www.ibisworld.com/united-states/number-of-businesses/web-design-services/4586/ | 2026-11-21 |
| 2 | 30,000+ agencies; 2,140 surveyed; median 5-page site $3,850; retainer $950/mo; care plan $249/mo | https://lindo.ai/reports/web-design-agencies-united-states | Apr 2026 |
| 3 | 832,521 → 845,000 US franchise establishments in 2026; output $907.3B → $921.4B | https://www.franchise.org/franchising-economic-outlook/ | 2026-11-21 |
| 4 | 828 FDD brands, 303,139 locations, 368 units/brand avg, median unit revenue $674,416, marketing fee ~3.5% | https://frandera.com/state-of-franchising-2025 | Generated 2026-11-21 |
| 5 | 502,024 US IT-consulting enterprises in 2026 (snippet) | https://www.ibisworld.com/united-states/number-of-businesses/it-consulting/1415/ | 2026-11-21 |
| 6 | ~40,000 US MSPs (2019 ConnectWise estimate) | https://www.mspresources.org/blog/how-many-msps-in-the-us-and-worldwide | 2026-11-21 |
| 7 | 111,244 vertical-SaaS companies worldwide; 34,964 US; Feb 2026 (snippet) | https://tracxn.com/d/sectors/vertical-saas/__lBgpM-wMjFEil4mU-rLN7aipI6z-10MznvPZNS2l9UI/companies | Feb 2026 |
| 8 | 5,760 Title IV institutions in 2024–25 (from 5,819) | https://educationresearchreport.blogspot.com/2025/09/new-data-release-on-postsecondary.html | Sep 2025 |
| 9 | 6,100 US hospitals in 2026; 5,121 community; 3,567 in systems | https://www.aha.org/statistics/fast-facts-us-hospitals | Feb 2026 |
| 10 | 90,837 local governments in 2022; 91,438 in 2025 | https://www.census.gov/library/publications/2026/econ/govtorg2225.html | 2026 |
| 11 | IDP market $10.44B in 2026 → $31.57B 2031; 80% platform-team adoption by 2026; 3,400 Backstage orgs; 3–5 FTE/$150k–$650k build | https://www.mordorintelligence.com/industry-reports/platform-engineering-and-internal-developer-platform-idp-market | 2026 |
| 12 | 53% use Backstage/Port/both; 75% lose 6–15 hrs/week; 7.4 tools; n not disclosed | https://www.port.io/state-of-internal-developer-portals | 2025 report |
| 13 | Top platform teams: OSS+vendor 38.8%, OSS only 41.8%; n not disclosed; 2023 | https://humanitec.com/blog/build-vs-buy-internal-developer-platform-for-enterprise | 2023-07-07 |
| 14 | Webflow median $37,800; 135 purchases; $10,000–$81,540 | https://www.vendr.com/marketplace/webflow | 2026 |
| 15 | Sitecore median $60,944; $8,687–$396,007; typical first year $75k–$250k | https://www.vendr.com/marketplace/sitecore | 2026 |
| 16 | Optimizely median $81,447; 126 purchases; $26,460–$261,075; Content Cloud $40k–$60k small | https://www.vendr.com/marketplace/optimizely | 2026 |
| 17 | AEM list $80k–$200k; contract minimum $60k–$80k; first year $150k–$350k (secondary) | https://www.vendr.com/marketplace/optimizely | 2026 |
| 18 | Retool median $66,000; $24,800–$152,800; 159 purchases | https://www.vendr.com/marketplace/retool | 2026 |
| 19 | Duda White Label $199/mo monthly, $149/mo annual; 4 projects; extra $17/mo or $168/yr | https://www.duda.co/pricing | 2026 |
| 20 | Kinsta Agency 20 $340/mo monthly, $255/mo annual; extra site $30/mo | https://kinsta.com/pricing/ | 2026 (promo live) |

## 8. Unverified / assumption

- **Agency fleet distribution** (70/20/8/2 split; 2% at 100+ sites) is an assumption. No public dataset gives client counts per agency. This single assumption moves agency SAM by ~4×.
- **Agency willingness to pay $20k–$60k** is untested. Current spend is derived from published Duda/Kinsta list prices, not invoices; agencies may absorb hosting into retainers and resist a separate platform line.
- **Franchise brand count** is derived (845,000 ÷ 368 = 2,296). The 828 FDD brands are a floor, not the universe; 65% with 20+ units is an assumption.
- **Franchise web-platform spend per brand** is not verified. The 3.5% marketing fee is sourced, but the share allocated to sites/pages is an assumption; no public per-location price from Yext/Uberall was verified.
- **Vertical SaaS customer counts and build-vs-buy rates** (15% with 50+ customers; 10% buy) are assumptions. Tracxn's 111,244 is a broad company count, not a count of vendors with per-customer sites.
- **SI/MSP web-delivery subset** (5% of IT consultants; 10% of MSPs) is an assumption; the 40,000 MSP figure is a **2019** estimate. The 502,024 IT-consulting count is from a search snippet, not a full page read.
- **Public-sector procurement cycle** (9–18 months) is an assumption; no tender timeline was measured. Microsite counts per institution are also unverified.
- **Signer roles** (founder, CMO, CTO, CIO, Head of Platform) are inferred from buying-centre structure; no buyer interviews were conducted.
- **Sales-cycle ranges** are estimates; only Vendr's negotiation guidance supports long cycles (Webflow 60–90 days before start; Sitecore 90–120 days before decision).
- **No 2025–26 build-vs-buy survey with a published sample size was reachable.** Port 2025 and Humanitec 2023 publish percentages but not n; treat the percentages as directional.
- **AEM pricing is secondary** (Vendr's Optimizely comparison table). The direct Vendr AEM page returned **404**.
- **Clutch/GoodFirms listing counts were not usable**: clutch.co/agencies exceeded the 2 MB fetch limit. No Clutch count is asserted.
- **Agency markup percentage** is not published. Resale/white-label structure is verified; the markup level is an assumption.
- **Kinsta prices were read during a Black Friday promotion.** Annual list ($255/mo Agency 20) and monthly list ($340/mo) are used where possible; per-site $30/mo is stable.
- **UK/EU counts** were not comprehensively verified: UK has **50,000+** franchised units and **£19.1B** contribution (Barclays, Jul 2025, citing BFA), but EU brand counts were not fetched.
- **Platform-engineering fit** is a product judgment: the market is real and well-funded, but the unit of sale (client-facing tenant site) does not match the IDP unit (internal service).

## 9. Beachhead recommendation (for a 1–3 person team)

**Pick agencies with 100–200 client sites.** They are the only segment where (a) the fleet already exists, (b) the current hosting/white-label spend is **$21k–$59k/yr** — already inside the price band, so no new budget category is needed, (c) the signer is the founder/managing partner and the cycle is weeks, not quarters, and (d) the agency can rebill the platform to clients, giving a channel multiplier a small team cannot buy. Franchise has the stronger liability story and the cleaner budget line, but a 1–3 person team cannot absorb 3–9 month RFP cycles and franchisee advisory councils; vertical SaaS has the higher ACV but a build-vs-buy risk that requires engineering proof. Start with the 100–200-site agency, price at **$30k for 100 tenants + per-tenant expansion**, and use the exportable release-attestation record as the wedge against Duda/Kinsta, which compete on hosting and white-label rather than audit evidence (feature comparison not exhaustive).
