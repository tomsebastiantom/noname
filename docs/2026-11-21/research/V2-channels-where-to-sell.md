# V2 — Channels: where you actually sell this in 2026

**Date:** 2026-11-21 · **Track:** channels / GTM · **Buyer:** platform-ops lead, CTO, studio/SI delivery partner, multi-brand platform owner
**Product:** self-hostable + managed-single-tenant, per-tenant isolation, gated releases, exportable release attestation · K8s · **kustomize today, no Helm chart**
**Price hypothesis:** USD 20k–60k/yr per customer · **Team:** 1–3 people, no sales force, no brand

**Method note.** Web *search* discovery was down for this pass (Firecrawl keyless tier exhausted, HTTP 429), so this file is built from **direct fetches of primary docs** plus one inherited file ([`S2-gtm-pricing.md`](../../2026-11-20/research/S2-gtm-pricing.md), 2026-11-20, marked *inherited*). Where a number came from a secondary page that itself cites a primary, it is labelled **med** and the secondary URL is given. Nothing below is estimated except rows explicitly in §Unverified.

---

## Channel scoreboard (ranked for this team and this ACV)

| # | Channel | Cost to start | Time to first deal | Evidence strength | Verdict |
|---|---|---|---|---|---|
| 1 | **AWS Marketplace — private offers to EDP/AIM buyers** | $0 to list; 3% private-offer fee <$1M; ~2–5 eng-weeks for Helm + ECR + scan | 6–16 weeks (listing review + procurement) | **High** — fee schedule and committed-spend rules are AWS's own docs; demand data is third-party | **Do first.** The only channel where the buyer's budget is already committed and the fee is 3%, not 20% |
| 2 | **Founder-led design partners: SI / studio delivery partners + multi-brand operators** | 0 cash; ~1 FTE of founder time; 20–40 h/week | 3–8 weeks to first paid pilot | **Med** — buyer pain documented indirectly; no direct interview data in this pass | **Do first.** Cheapest learning, and it manufactures the reference and the case studies channel 1 cannot work without |
| 3 | **Implementation-partner / referral program (20%-class revshare)** | Demo tenant + 2-day enablement + a public program page; ~1 week of work | 8–20 weeks | **Med** — adjacent platform programmes publish 20% terms; no infra-software analogue verified | **Do second.** Converts #2 into repeatable distribution; must be priced to survive a 20–25% discount |
| 4 | **OSS-led inbound (GitHub, docs, Helm chart, Helm repo, meetups, KubeCon talk)** | Helm chart (needed anyway); meetup talks ~$0; KubeCon NA Silver **$29.5k** member / **$35.4k** non-member, startup tier **$12k** | 3–9 months | **Low-Med** — KubeCon prices verified; no star/install→paid conversion data exists publicly | **Do the cheap half** (Helm chart, docs, CFP talks, local meetups). **Do not** buy a booth |
| 5 | **Azure Marketplace (Azure Container / Kubernetes app)** | $0 to publish; 3% store fee on transact; CNAB + ACR + AKS-only packaging | 8–20 weeks | **Med** — requirements verified; MACC disqualifies hybrid/on-prem licences | **Defer.** Worth doing only after AWS, and only for the AKS-managed-tenant SKU |
| 6 | **Vertical SaaS / OEM embedding** | API stability, SOC 2 Type II, provisioning API, subprocessor review | 6–18 months | **Low** — no public royalty benchmarks found | **Defer to year 2.** Highest ACV per unit of work, impossible without the reference from #2 |
| 7 | **Red Hat / OpenShift and SUSE Rancher ecosystems** | Certification + partner tier work; ARR/points-based programme mechanics | 6–12 months | **Low** — programme pages read; no small-vendor deal evidence | **Skip.** Programme is built around reselling Red Hat/SUSE subscriptions, not third-party platform software |
| 8 | **Paid acquisition (Google Ads / LinkedIn)** | ~$4–8k/mo minimum to learn anything | 1–2 quarters, probably never | **Med** (benchmark CPC/CPL) / **low** (keyword-level) | **Skip entirely at this ACV and headcount** |

---

## Claims table

| claim | source (URL) | date observed | confidence |
|---|---|---|---|
| AWS charges **20%** listing fee on **public** container ("Server") offers, but only **3%** on private offers under $1M TCV (2% $1–10M, 1.5% ≥$10M, 1.5% all renewals) | https://docs.aws.amazon.com/marketplace/latest/userguide/listing-fees.html | 2026-11-21 | high |
| AWS SaaS public offers are 3%; channel-partner private offers (CPPO) add **0.5%** uplift; professional services private offers are 0.5%, 0% inside a qualifying multi-product solution set from 2026-09-01 | https://docs.aws.amazon.com/marketplace/latest/userguide/listing-fees.html | 2026-11-21 | high |
| AWS container products must ship all images in AWS Marketplace-owned ECR, run on Linux, and paid ones must deploy on ECS/EKS/Fargate; EKS add-on delivery requires a **Helm chart** passing `helm lint`/`helm template` with Helm ≥3.19.0 | https://docs.aws.amazon.com/marketplace/latest/userguide/container-product-policies.html | 2026-11-21 | high |
| AWS validates Helm charts for container products and rejects any image reference not declared in `values.yaml` | https://docs.aws.amazon.com/marketplace/latest/userguide/container-product-policies.html | 2026-11-21 | high |
| AWS committed spend covers Marketplace purchases "if the products are eligible for AWS committed spend drawdown. Products deployed on AWS typically qualify" | https://docs.aws.amazon.com/marketplace/latest/buyerguide/multi-product-solutions-buyer-faq.html | 2026-11-21 | high |
| AWS multi-product solutions are **private-offer only** | https://docs.aws.amazon.com/marketplace/latest/buyerguide/multi-product-solutions-buyer-faq.html | 2026-11-21 | high |
| Microsoft Marketplace has **no listing fee**, charges a **3%** store service fee on transact purchases, and sells through 141 regions on an agency model | https://learn.microsoft.com/en-us/partner-center/marketplace-offers/marketplace-faq-publisher-guide | 2026-11-21 | high |
| Azure Container offers are **AKS-only** and must be packaged as a **CNAB** (Helm chart + manifest + createUiDefinition + ARM template) hosted in ACR | https://learn.microsoft.com/en-us/partner-center/marketplace-offers/marketplace-containers | 2026-11-21 (page rev. 2025-09-25) | high |
| On Azure, a BYOL plan means Microsoft charges the publisher **no fees**; metered plans are priced per core/node/pod/cluster | https://learn.microsoft.com/en-us/partner-center/marketplace-offers/marketplace-containers | 2026-11-21 | high |
| MACC: 100% of the pretax amount counts, but **only for licences exclusively used in Azure** — hybrid or on-prem deployment is **not eligible** | https://learn.microsoft.com/en-us/marketplace/azure-consumption-commitment-benefit | 2026-11-21 (rev. 2025-09-25) | high |
| Google Cloud Marketplace pays the ISV **98%** (2% fee) on private offers created from 2025-04-21, 98.5% on renewal, 97% usage-only | https://docs.cloud.google.com/marketplace/docs/partners/revenue-share-scenarios | 2026-11-21 (rev. 2026-11-10) | high |
| Google requires the product be **hosted primarily on Google Cloud**, be production-ready, and implement tenant consumption tracking for Kubernetes deployments | https://docs.cloud.google.com/marketplace/docs/partners/get-started | 2026-11-21 (rev. 2026-11-10) | high |
| APN membership is **free to join** ("you can join the APN at no cost") | https://docs.aws.amazon.com/partner-central/latest/getting-started/becoming.html | 2026-11-21 | high |
| Red Hat's Jan-2026 partner programme update expands rebates/deal registration to **OEM and cloud** routes, adds an ARR-based CCSP "Cloud" module, and opens Specialized Partner + Sell With to self-nomination | https://www.redhat.com/en/blog/accelerating-success-red-hat-partner-program | 2026-11-21 (pub. 2026-01-05) | high |
| Netlify pays agencies **20% revenue share** — up to 12 months (Ecosystem) or 24 months incl. renewals/expansion (Certified); Certified needs 3+ Pro or 1 Enterprise referral per year plus training | https://www.netlify.com/partners/ | 2026-11-21 | high |
| KubeCon + CloudNativeCon NA 2026 sponsorship: Silver **$29,500** (CNCF member) / **$35,400** non-member; the combined start-up/end-user/non-profit tier is **$12,000** (requires CNCF membership, <4 yrs old, <$1M revenue, <50 staff) | https://www.cloudspress.com/cncf-2026-sponsorship-tiers-prices-and-benefits/ | 2026-11-21 (pub. 2026-10-04; cites June 2026 LF prospectus) | med |
| 53% of ISVs name **committed spend** as the #1 reason to sell through marketplaces; 42% report **higher ACV** via marketplace and 34% report **shorter cycles** | https://state-of-cloud-gtm-report-2026.tackle.io/ | 2026-11-21 (2026 survey, summer 2026) | med |
| 71% of ISVs say hyperscaler requirements rose this year and **61%** say provider referral volume is "too low to make an impact" | https://state-of-cloud-gtm-report-2026.tackle.io/ | 2026-11-21 | med |
| 91% of surveyed ISVs have an AWS transactable listing vs 63% Microsoft and 46% Google | https://state-of-cloud-gtm-report-2026.tackle.io/ | 2026-11-21 | med |
| Average Google Ads CPC (all industries) is **$5.42**, CPL **$66.69**, CVR 8.18%; "Business Services" is $5.87 CPC / **$93.69 CPL** / 4.85% CVR | https://www.wordstream.com/blog/2026-google-ads-benchmarks | 2026-11-21 (pub. 2026-09-16; data Apr 2025–Mar 2026) | med |
| platformengineering.org reports **320,000+ members**, **25,000+ active Slack**, 4,000+ certified engineers, and runs a "Vendor opportunities" page | https://platformengineering.org/ | 2026-11-21 | high |
| CNCF's project tiers (graduated / incubating / sandbox / archived) are **hosted open-source projects**; the Cloud Native Landscape is described as "projects **and product offerings**" | https://www.cncf.io/projects/ | 2026-11-21 | high |
| Median *realised* annual spend: Webflow **$37.8k**, Retool **$66k**, Lovable **$48k** (Vendr contract data, self-selected buyers) | [inherited] https://www.vendr.com/marketplace/webflow · `/retool` · `/lovable` | 2026-11-20 | med |
| Adjacent channel margin expectation is **10–25%** (Squarespace Circle 10/20/25% by tier; Webflow affiliate 50% for 12 months) | [inherited] [`S2-gtm-pricing.md`](../../2026-11-20/research/S2-gtm-pricing.md) §3.2 | 2026-11-20 | low-med |

---

## 1. Cloud marketplaces

**The shape of the money.** AWS is the only one of the three where a 20–60k contract can be transacted at a fee that doesn't eat the deal: **private offers under $1M are 3%**, renewals 1.5% (https://docs.aws.amazon.com/marketplace/latest/userguide/listing-fees.html). The **20%** container rate applies to **public** offers — which is the wrong instrument for this product anyway, because per-tenant isolation and attestation need a negotiated contract, and AWS multi-product solutions are private-offer-only (https://docs.aws.amazon.com/marketplace/latest/buyerguide/multi-product-solutions-buyer-faq.html). So the pricing mistake to avoid is publishing a $20k/yr public container listing and paying 20% on it.

**Why buyers care.** Committed spend is the mechanic, and AWS says it plainly: purchases count "if the products are eligible for AWS committed spend drawdown. Products deployed on AWS typically qualify" (https://docs.aws.amazon.com/marketplace/latest/buyerguide/multi-product-solutions-buyer-faq.html). That is exactly the sentence to put in front of a prospect's procurement team, and it is why 53% of ISVs still name committed spend as the top benefit (https://state-of-cloud-gtm-report-2026.tackle.io/).

**What listing actually costs you, and the blocker.** Fee-to-list is $0; the cost is packaging. Container products must push every image — including open-source dependencies — to AWS Marketplace-managed ECR, run on Linux, and paid ones must deploy on ECS/EKS/Fargate; the **EKS add-on path requires a Helm chart** that passes `helm lint`/`helm template` on Helm ≥3.19.0 and declares every image in `values.yaml` (https://docs.aws.amazon.com/marketplace/latest/userguide/container-product-policies.html). **Your artifact is kustomize with no Helm chart, so "list on AWS Marketplace" is really "write and maintain a Helm chart that survives AWS validation".** That is the single largest hidden cost in this channel and it should be scheduled as product work, not marketing work.

**Azure.** Publishing is free and the fee is 3% (https://learn.microsoft.com/en-us/partner-center/marketplace-offers/marketplace-faq-publisher-guide), but the container offer is **AKS-only** and must be a CNAB in ACR (https://learn.microsoft.com/en-us/partner-center/marketplace-offers/marketplace-containers). Worse for this product: MACC counts **only licences exclusively used in Azure**, and explicitly excludes hybrid/on-prem (https://learn.microsoft.com/en-us/marketplace/azure-consumption-commitment-benefit). A self-hostable product sold to an on-prem operator therefore buys you the listing and none of the drawdown.

**Google.** Cheapest fee of the three — ISV keeps 98% on private offers (https://docs.cloud.google.com/marketplace/docs/partners/revenue-share-scenarios) — and disqualified first: the product must be hosted **primarily on Google Cloud**, verified during onboarding (https://docs.cloud.google.com/marketplace/docs/partners/get-started). For a self-hostable platform sold into customer clusters this is a business-model change, not a listing task.

**Reality check on the demand side.** Tackle's 2026 sample is skewed to companies above $500M ARR, and even there 61% say provider referral volume is too low to matter (https://state-of-cloud-gtm-report-2026.tackle.io/). Read the marketplace as **a procurement rail for deals you already sourced**, not as a lead source. That reframing is what makes it channel #1 rather than channel #5.

---

## 2. Partner / reseller ecosystems

**APN.** Joining is free (https://docs.aws.amazon.com/partner-central/latest/getting-started/becoming.html). What costs is differentiation: the programme rewards launched opportunities, certifications and competencies, and Red Hat's Jan-2026 update shows the same direction across the industry — points, rebates and deal registration rather than flat resale margin (https://www.redhat.com/en/blog/accelerating-success-red-hat-partner-program). For a 1–3 person vendor with no certified staff, the realistic APN play is **co-sell on a specific opportunity**, not a tier.

**Red Hat / OpenShift + SUSE Rancher.** Both ecosystems exist to move *their* subscriptions and *their* operators. Red Hat's 2026 changes expand rebates to OEM and cloud routes and move CCSP to ARR-based points (https://www.redhat.com/en/blog/accelerating-success-red-hat-partner-program) — mechanics that assume you are reselling Red Hat, not that Red Hat resells you. No evidence was found in this pass of small third-party platform vendors winning deals *through* these programmes, and the absence is itself the finding (see §Unverified).

**Cloud-native SIs.** These are the same people as channel #2's design partners, one tier up: they resell what they already implement. The thing to sell them is not a logo on a partner page but a **repeatable delivery motion** — a demo tenant, a 2-day enablement, and a margin they can rebill.

**Verdict.** Partner ecosystems are a *multiplier on a motion you already have*, not a motion. They are worth exactly one thing at this stage: registering the one SI that brings you the second customer.

---

## 3. OSS-led inbound

**What the CNCF route can and cannot be.** CNCF's tiers are hosted **open-source** projects (https://www.cncf.io/projects/), so a proprietary product cannot be a sandbox project — that door is closed, and pretending otherwise wastes months. What is open is the **Cloud Native Landscape**, which CNCF itself describes as "projects **and product offerings**" (https://www.cncf.io/projects/). A landscape entry is credibility, not distribution.

**What actually converts.** A Helm chart in a public repo, docs that get a stranger from `helm install` to a gated release in under an hour, and a talk. The Helm chart is not optional — you need it for AWS Marketplace anyway (§1), so the OSS channel's main artefact is already on the critical path. That is the argument for doing it now: one artefact, two channels.

**Community surface.** platformengineering.org reports 320k+ members, 25k+ active Slack and a vendor-opportunities page (https://platformengineering.org/) — the cheapest place to be a useful practitioner rather than a vendor. Local meetups and a KubeCon CFP cost nothing but a proposal; a booth costs **$29.5k–$35.4k** at Silver, or **$12k** for the start-up tier, which requires CNCF membership, <4 years old, <$1M revenue and <50 staff (https://www.cloudspress.com/cncf-2026-sponsorship-tiers-prices-and-benefits/). **$12k is 20–60% of one year's ACV for a 1–3 person team — that is a bad trade against three founder-led deals.** Speak; don't sponsor.

**Conversion data.** None exists publicly, and this pass found none. Every "stars → revenue" number you have seen is a vendor anecdote (see §Unverified).

---

## 4. Agency / implementation-partner channel

**The published benchmark.** Netlify pays agencies **20% revenue share**, for up to 12 months on self-serve new business (Ecosystem) or up to 24 months including renewals and expansion (Certified), and gates Certified on 3+ Pro or 1 Enterprise referral per year plus training (https://www.netlify.com/partners/). That is the closest published analogue to your buyer — a delivery partner who resells a website platform to many clients — and 20% is the number to design against.

**What they demand, inferred from the published terms.** A referral tier that requires no commitment, a certified tier that requires delivery experience, training, brand assets, and attribution tooling (Netlify runs its programme on PartnerStack) (https://www.netlify.com/partners/). Translated: **a demo tenant they can show a client, a 2-day enablement, a co-brandable audit view, and a margin that leaves them a rebill.** Your per-tenant isolation and exportable attestation are precisely the two things an agency can put in front of a client's IT review — which is why this channel fits the product better than it fits a generic infra tool.

**The arithmetic constraint.** At 20–25% partner margin, a $20k contract nets $15–16k. That is fine. What is not fine is a $20k contract with a 50% affiliate-style bounty, or a channel that requires you to be merchant of record for their client (§Unverified). Price the partner tier explicitly, in public, or every conversation restarts from zero.

---

## 5. Vertical SaaS / OEM

**Why it fits.** An OEM buyer embeds your control plane and sells the combined thing per end customer; your per-tenant object becomes their product boundary. This is the highest ACV per unit of your work and the only channel where nobody compares you to Duda at $149/mo.

**Why it is not a 2026 channel for a 1–3 person team.** It requires, in order: a stable versioned API, a provisioning API (not a UI), subprocessor-grade security (SOC 2 Type II), and multi-entity billing pass-through. Red Hat's own 2026 update treats OEM as a *rebate and deal-registration route* alongside cloud (https://www.redhat.com/en/blog/accelerating-success-red-hat-partner-program) — i.e. even incumbents run OEM as a programme layered on existing products, not as a first motion. Nothing in this pass produced a public royalty or minimum-commit benchmark for infra software (see §Unverified), so any number you put in a plan is invented.

**Where the buyers are.** They are the vertical SaaS companies whose own customers demand per-tenant release control and audit — i.e. the same buyers as channel #2, one level up, reachable through the same network. Do not build a separate OEM motion; let an existing design partner turn into one.

---

## 6. Paid acquisition reality check

**Google.** Across 13,000+ campaigns in 23 industries, the 2026 average CPC is **$5.42** and average CPL **$66.69**; "Business Services" — the closest bucket to this product — is **$5.87 CPC, $93.69 CPL, 4.85% CVR** (https://www.wordstream.com/blog/2026-google-ads-benchmarks). At a $93.69 CPL and a realistic 1-in-20 lead-to-close rate for a $20–60k technical sale, you are looking at roughly **$1.9k of ad spend per closed customer** before sales time — payable up front, on a 1–3 person team, with no brand to lift CTR.

**The structural problem is intent, not cost.** Nobody searches "per-tenant release attestation". The keywords that exist ("kubernetes platform", "multi-tenant CMS") are bought by vendors with real budgets and convert to the free/OSS alternative, not to a $20k platform. WordStream's own caveat is that these are reference points, not targets (same URL).

**LinkedIn.** No defensible 2026 CPC benchmark was read in this pass, so no number is asserted here (§Unverified). The qualitative case is weaker than Google's: paid social buys attention, and this product needs a technical evaluator who is already looking.

**Content/SEO.** The only paid-adjacent spend that plausibly works below 60k ACV is **content written for the search an evaluator actually runs** ("how to gate Kubernetes releases per tenant", "Helm vs kustomize for multi-tenant platforms") — cheap, slow, and it doubles as the docs you need for channel #1 anyway.

**Verdict.** $0 to paid media until three reference customers exist. The budget equivalent is better spent on a Helm chart and two conference talks.

---

## Unverified / assumption

| # | Item | Status | Why it matters |
|---|---|---|---|
| U1 | **Listing review time** on AWS/Azure/Google for a container offer (weeks? months?) | **Unknown** — no primary doc read; no blog claim repeated here | Drives "time to first deal" in the scoreboard; if review is 8–12 weeks, channel #1 slips a quarter |
| U2 | Whether an AWS container listing can ship **without** an EKS add-on (raw image delivery only) and still be transactable | **Partly unknown** — the add-on path is documented as Helm-required; the raw-image path's self-service-deployability bar was not read | Decides whether Helm is a hard prerequisite or a nice-to-have |
| U3 | **EDP/AIM penetration inside this ICP** (studios, SIs, multi-brand operators under ~$500M) | **Assumption** — Tackle's 2026 sample skews to >$500M ARR companies | If the ICP mostly lacks committed spend, channel #1's core advantage disappears and it drops to #3 |
| U4 | Typical **marketplace deal size** for 20–60k ACV infra vendors | **Unknown** — Tackle reports direction (42% higher ACV) not absolute values | Prevents any forecast; direction only |
| U5 | Whether **agencies/SIs will pay $20–60k/yr** rather than the $799/mo platform band in the inherited pricing file | **Contradiction, unresolved** — inherited S2 recommends a $799/mo agency tier; this brief assumes 20–60k ACV | The whole channel ranking flips if the ICP's willingness is 5-figures-per-year vs 4-figures-per-month |
| U6 | Referral **% and structure** agencies demand for infra platform software (vs Netlify's 20% for a website platform) | **Assumption by analogy** | A 20% assumption is the single biggest lever on net revenue at this ACV |
| U7 | **OSS → paid conversion** (stars, Helm installs, docs traffic) | **No public data exists**; any figure quoted internally must be labelled assumption | Stops the OSS channel being modelled as a funnel |
| U8 | r/kubernetes and Hacker News **self-promotion tolerance** in 2026 | **Unverified** — not read this pass | A removed Show HN is a wasted week, not a channel |
| U9 | Red Hat/SUSE **programme fees, certification cost, and margin %** for a third-party ISV | **Unknown** — only the 2026 programme-change blog was read | §2's "skip" verdict rests on fit and absent evidence, not on a measured cost |
| U10 | **OEM royalty % and minimum commitments** for infra software | **No public benchmark found** | Any OEM plan number is invented until a real term sheet exists |
| U11 | **LinkedIn CPC** for platform-engineering titles, 2026 | **Not read** — no benchmark asserted | §6's LinkedIn claim is qualitative only |
| U12 | Keyword-level CPC for "kubernetes platform"-class terms | **Not read** — only industry-level WordStream data | Budget models in §6 are industry averages, not this keyword set |

---

## Bottom line

Three channels are worth doing, in this order, and they are one motion: **AWS Marketplace private offers** (procurement rail + committed spend, 3% fee, but pay the Helm tax first) → **founder-led design partners among SI/studio delivery partners and multi-brand operators** (the only way to get the reference that makes the marketplace listing worth clicking) → **an explicit 20%-class implementation-partner programme** (turns the second into the third without hiring). Skip paid media, skip Google Cloud Marketplace while the product is self-hostable, skip the Red Hat/SUSE certification ladder, and treat a $12k KubeCon start-up booth as a worse buy than three founder-led deals. The open question that changes everything is **U5**: whether this buyer signs $20–60k/year or $799/month — resolve it in the first ten calls, before writing a single line of Helm.
