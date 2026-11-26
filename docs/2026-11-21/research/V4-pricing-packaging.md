# V4 — Pricing & packaging for self-hosted / managed-single-tenant infrastructure

Researched 2026-11-21. All prices are USD, list, as read on vendor pricing pages that day unless marked *secondary*.
Search discovery was down (Firecrawl keyless 429); pages were fetched directly from known URLs with the local engine,
so every figure below was read off the page cited. Aggregator pages (Vendr, costbench, vendorbenchmark) are marked
*secondary* and never used as the sole basis for a recommendation.

Product being priced: OSS core (K8s/kustomize) + managed single-tenant deployment in the customer's cloud, fleet of
brand sites, per-tenant isolation, gated releases/rollback, exportable release attestation. 1–3 people. Invoice/licence,
no metering. ACV hypothesis $20k–60k.

---

## Recommended price architecture (three options, all inside the $20k–60k hypothesis)

Design rules, from the evidence: **price the platform, not the site** (Duda's own FAQ separates "access to the platform"
from "individual site subscriptions" — the only public per-site anchor is $168/yr, far below our ACV need);
**sell the SLA, not the features** (Temporal publishes "No features locked behind plan upgrades" and monetises the
support/SLA add-on instead); **make the licence auditable from the product itself** (the attestation export is the
licence-compliance artefact, so no billing system is needed).

| | **A — Platform** | **B — Attested** (recommended) | **C — Fleet** |
|---|---|---|---|
| Licence / yr | **$24,000** | **$42,000** | **$60,000** |
| Support & SLA line | 18% = **$4,320** | 20% = **$8,400** | bundled (24/7) |
| **Year-1 ACV** | **$28,320** | **$50,400** | **$60,000** |
| Deployments | 1 managed single-tenant | 2 (prod + DR) | 3 (multi-cloud / +staging) |
| Brand sites included | 10 | 25 | 50 |
| Environments / release rings | 3 | 5 | unlimited |
| SSO | OIDC/SAML | + SCIM | + SCIM, custom role mapping |
| Attestation | export JSON+PDF, 3-yr retention | + auditor read-only workspace, 7-yr retention, quarterly review | + unlimited auditor seats, signed bundles, custom controls |
| Support | 8×5, 8h P2 / 4h P1 | 8×5 + named engineer, 99.9% SLA, 4h P1 | 24/7, 30-min P0, named engineer 0.25 FTE |
| Site overage | $600/site/yr >10 | $600/site/yr >25 | $600/site/yr >50 |
| Precedent anchor | Grafana Cloud Enterprise $25,000/yr minimum commit; Portainer Scale $2,095/yr for 5 nodes | Vendr: Grafana self-hosted mid-market contracts $25k–$100k/yr | Temporal Enterprise 30-min P0 24/7 + dedicated platform architect; Portainer Enterprise 24/7 + assigned engineer |

**ACV math.** A: $24,000 + $4,320 = **$28,320**; a 20-site customer = $24,000 + 10×$600 + $4,320 = **$34,320**.
B: $42,000 + $8,400 = **$50,400**; a 40-site customer = $42,000 + 15×$600 + $8,400 = **$59,400**.
C: **$60,000** all-in. Ten B customers = **$504,000** ARR on one code path.

**Discount policy (published, not negotiated).** 10% for 1-yr prepay, 15% for 2-yr, 20% for 3-yr prepay; hard floor
**$20,000** ACV; max 3 design partners at 40% off B for 12 months against a public case study. Traced to Vendr's
observed 10–20% for annual and 20–35% for multi-year on Grafana deals.

**Pilot.** 45-day paid pilot at **$6,000**, 100% credited against year 1; free 30-day technical eval (no attestation
export). Traced to Portainer's 45-day Enterprise trial and Temporal's 90-day $150-credit trial; note that no vendor in
this set publishes a *paid* pilot, so the paid-pilot norm is our inference, not a sourced fact.

**Why B is the default.** It is the only option whose total ($50,400) sits inside the observed self-hosted mid-market band while remaining one invoice a 1–3 person company can deliver.

---

## Claims table

| claim | source (URL) | date observed | confidence |
|---|---|---|---|
| GitLab Premium is $29/user/mo billed annually on **Self-Managed**; Ultimate is custom-priced; Free is $0 | https://about.gitlab.com/pricing/ | 2026-11-21 | high |
| GitLab puts "Compliance and Governance" and "Software Supply Chain Security" in Ultimate only | https://about.gitlab.com/pricing/ | 2026-11-21 | high |
| Grafana Cloud Pro starts at $19/mo + usage; Cloud Enterprise starts at a **$25,000/year spend commit** | https://grafana.com/pricing/ | 2026-11-21 | high |
| Grafana OSS is free; Enterprise adds premium support, custom retention, BYOC deployment | https://grafana.com/pricing/ | 2026-11-21 | high |
| Temporal Cloud is $50 per million actions PAYG, self-service down to $25/M; active storage $0.042/GBhr | https://temporal.io/pricing | 2026-11-21 | high |
| Temporal support add-on = **greater of $500/mo or 10% of usage**; Business = 2h P0 business hours | https://temporal.io/pricing | 2026-11-21 | high |
| Temporal Enterprise = 30-min P0 24/7 + dedicated platform architect; Mission Critical = 15-min P0 | https://temporal.io/pricing | 2026-11-21 | high |
| Temporal states "No features locked behind plan upgrades" — SLA is the paid axis, not features | https://temporal.io/pricing | 2026-11-21 | high |
| Portainer is priced **per node**: Starter $1,045/yr (5/10/15 nodes), Scale $2,095/yr (5–25 nodes) | https://www.portainer.io/pricing | 2026-11-21 | high |
| Portainer Enterprise adds 24/7 support option, assigned support engineer, security assessment report, TAA certificate | https://www.portainer.io/pricing | 2026-11-21 | high |
| Directus self-host: Core $89/mo, Team $499/mo on annual commitment ($5,988/yr); SSO unavailable on Core | https://directus.io/pricing | 2026-11-21 | high |
| Directus meters extra SSO seats at $50/seat/mo and extra schema units at $100 per 25 collections | https://directus.io/pricing | 2026-11-21 | high |
| Supabase Team is $599/mo and is where SOC 2 / ISO 27001 artefacts, SSO, audit logs and PrivateLink appear | https://supabase.com/pricing | 2026-11-21 | high |
| Supabase Enterprise adds 24×7×365 support, uptime SLAs, TAM and "Custom Security Questionnaires" | https://supabase.com/pricing | 2026-11-21 | high |
| Strapi Cloud is per project: Starter $35, Pro $90, Business $450/mo; extra environment +$60/mo (Pro) or +$300/mo (Business) | https://strapi.io/pricing | 2026-11-21 | high |
| Airbyte OSS Core is free to self-host (ELv2); Plus $189/mo for 40 credits, scaling to $4,999/mo for 2,000 credits | https://airbyte.com/pricing | 2026-11-21 | high |
| Airbyte gates SSO at Plus, audit logging at Pro, and on-prem/hybrid at Enterprise Flex; support SLA 24h → 12h → 6h add-on | https://airbyte.com/pricing | 2026-11-21 | high |
| Duda White Label is $199/mo ($149/mo annual); an additional published site is $17/mo or **$168/yr** | https://www.duda.co/pricing | 2026-11-21 | high |
| Duda sells "platform access" separately from "individual site subscriptions" | https://www.duda.co/pricing | 2026-11-21 | high |
| Kosli prices on "what you need to record and how long you need to retain", annual contracts only, invoice capped for the term; SSO at Pro/Enterprise; on-prem + managed single tenant at Enterprise | https://www.kosli.com/pricing/ | 2026-11-21 | high (qualitative, no numbers) |
| Vanta publishes no prices; plans are gated by #frameworks and #questionnaires/yr (25 vs 144); Trust Center and security reviews are add-ons | https://www.vanta.com/pricing | 2026-11-21 | high (qualitative, no numbers) |
| Vanta reported at ~$7,500–$20,000/yr for a single framework; AWS-listed $14,000/$21,500/$23,000 for 1–20 employees | *secondary*: https://costbench.com/software/compliance-management/vanta/ , https://soc2auditors.org/insights/vanta-pricing/ | 2026-11-21 | low |
| Grafana Labs average/median contract value **$100,506**; range $32,313–$668,552; n=101 purchases | *secondary*: https://www.vendr.com/marketplace/grafana | 2026-11-21 | medium-low |
| Grafana self-hosted Enterprise: $50–$150+/user/yr; small-team contracts $5k–$25k/yr, mid-market $25k–$100k/yr | *secondary*: https://www.vendr.com/marketplace/grafana | 2026-11-21 | medium-low |
| Annual commitment yields 10–20% off; multi-year 20–35%; premium support adds 15–30% to contract value | *secondary*: https://www.vendr.com/marketplace/grafana | 2026-11-21 | medium-low |
| Perpetual-licence maintenance & support standard rate 18–22% of net licence per year | *secondary*: https://vendorbenchmark.com/glossary/software-maintenance-support-fees | 2026-11-21 | low |
| Inherited (2026-11-20): per-site retail for agency website platforms is $15–25/site/mo; Squarespace Circle publishes 10/20/25% partner discounts; Kinsta Agency $170/mo + $30/extra site | [T7-buyer-pricing-gtm.md](../../2026-11-20/research/T7-buyer-pricing-gtm.md) | 2026-11-21 (inherited) | medium |

---

## 1. Open-core splits that work

The split that recurs is **identity + governance + SLA**, not core function. Eight named cases, free vs paid:

- **GitLab** — Free ($0, 5 users/group on SaaS, CE self-managed) vs Premium **$29/user/mo** vs Ultimate (custom).
  Paid tier sells: SAML/SCIM SSO, merge-request approvals, SLA management, priority support (Premium); application
  security, supply-chain security, vulnerability management, **"Compliance and Governance"** (Ultimate). Read: compliance
  and audit surface is the top-tier differentiator, and it is *quote-only*.
- **Grafana Labs** — OSS Grafana free; Cloud Pro $19/mo + usage; Cloud Enterprise from **$25,000/yr** commit (premium
  support, custom retention, BYOC); self-hosted Grafana Enterprise per user or per cluster (*secondary*: $50–$150+/user/yr).
  Paid tier sells: enterprise plugins, enhanced auth (LDAP/SAML/OAuth), data-source permissions, reporting, support.
- **Portainer** — CE free (3 nodes) vs Business Edition **per node**: $1,045/yr (Starter) and $2,095/yr (Scale) for 5
  nodes; Enterprise = 24/7 option, assigned support engineer, security assessment report. Sells: fleet governance +
  assurance artefacts, priced by node.
- **Directus** — self-hosting allowed on every tier; Core $89/mo (3 seats, no SSO), Team $499/mo (10 SSO seats), Enterprise
  custom. Sells: **SSO seats ($50/seat/mo)** plus support tier; a free "Open Innovation Grant" (<$5M revenue, <50 staff)
  removes price as an objection for small builders while keeping SSO gated.
- **Supabase** — OSS/self-host free; Pro $25/mo; Team **$599/mo**; Enterprise custom. Sells at Team: SOC 2 + ISO 27001
  artefacts, SSO, audit logs, PrivateLink — i.e. **the compliance evidence package is the upgrade trigger**, at 24× Pro.
- **Strapi** — CE MIT free; Cloud per project $35 / $90 / $450/mo; Enterprise self-hosted is contact-sales (no public
  number). Sells: environments (+$60 to +$300/mo each), SSO, uptime SLA on Business.
- **Airbyte** — Core free (ELv2) self-host; paid = hosting + SSO (Plus) + audit logging/RBAC (Pro) + **on-prem/hybrid
  deployment (Enterprise Flex)**. Sells: in-boundary deployment and support SLAs.
- **Temporal** — counter-example worth copying: OSS free, Cloud consumption-priced, and the page explicitly says
  "**No features locked behind plan upgrades**". They monetise operations (SLA, named architect), not capability gates.

Takeaway for a 1–3 person team: keep the OSS core genuinely useful (release gating, rollback, attestation export all in
OSS), and gate (a) managed single-tenant operation, (b) SSO/SCIM, (c) evidence retention + auditor access, (d) SLA.

## 2. Self-hosted price meters — eight real examples with numbers

| meter | vendor | what the page says |
|---|---|---|
| **per node** | Portainer | $1,045/yr for 5 nodes (Starter), $2,095/yr for 5 nodes (Scale) → ~$209/node/yr at 5 nodes; Enterprise custom |
| **per core / capacity unit** | Airbyte (Pro / Enterprise Flex) | priced by "Data Workers", a capacity unit; volume-based plans are explicitly the *cheap* end (Standard $20/mo) |
| **per seat** | GitLab | Premium $29/user/mo self-managed; Ultimate custom |
| **per seat (add-on)** | Directus | $50/seat/mo above the included 10 SSO seats |
| **per environment / per cluster** | Strapi | +$60/mo per extra environment (Pro), +$300/mo (Business); Grafana Enterprise also quoted per user *or per cluster* (*secondary*) |
| **per tenant / per site** | Duda | White Label $199/mo ($149 annual); extra published site $17/mo or $168/yr |
| **flat platform fee** | Supabase Team $599/mo; Grafana Cloud Enterprise **$25,000/yr** minimum commit; Temporal Business $500/mo floor | — |
| **platform fee + support %** | Temporal | support add-on = greater of **$500/mo or 10% of usage** |
| **consumption** | Temporal $50/M actions ($25/M at self-service volume), $0.042/GBhr active storage; Airbyte credits ($189 per 40 credits) | — |

Note what is *absent*: no vendor in this set prices a self-hosted product per **release** or per **artefact**. Per-site and
per-node are the two meters that survive contact with an invoice-only motion; per-seat collapses for us (a 1–3 person
company's buyer has ~5 named users, so seats cap ACV at a few thousand).

## 3. Support / SLA pricing

- **As a % of licence:** 18–22% of net licence per year is the stated industry norm for maintenance + support on
  perpetual/term licences (*secondary*, low confidence — this is an aggregator glossary, not a primary benchmark).
  The one **primary** percentage in this set is Temporal's **10% of usage, minimum $500/mo**. Our 18–20% line therefore
  sits at the conservative end for a product where support *is* the delivery.
- **SLA ladder that is actually published:** Temporal 2h P0 business hours (Business) → 30-min P0 24/7 (Enterprise) →
  15-min P0 + dedicated architect (Mission Critical). Airbyte 24h first response → 12h critical (Pro) → 6h critical
  (enterprise add-on). Portainer 9×5 next-business-day (Scale) → prioritized 9×5 with 24/7 option + assigned engineer
  (Enterprise). Supabase email → priority email + SLAs (Team) → 24×7×365 + TAM (Enterprise).
- **What "24/7 + named engineer" costs:** nowhere is it a published number. The three observable proxies are (i) it is
  only sold inside the top custom tier (Portainer Enterprise assigned engineer; Temporal dedicated platform architect;
  Supabase designated support in Enterprise), (ii) premium support "can increase total contract value by 15–30%"
  (*secondary* Vendr), (iii) Temporal's floor of $500/mo for a 2h-business-hours SLA. Our $8,400 (20% of $42k) for 8×5 +
  named engineer, and bundling 24/7 into the $60k tier, is consistent with those proxies.

## 4. ACV evidence in the $20k–60k band

- **Direct, in-band:** Grafana self-hosted Enterprise mid-market contracts **$25k–$100k/yr**, small-team $5k–$25k
  (*secondary* Vendr). Grafana Cloud Enterprise's published **$25,000/yr minimum commit** is a hard market floor for a
  "platform" purchase. Both bracket our A and B.
- **Above the band:** Vendr's Grafana average/median contract value is **$100,506** (range $32,313–$668,552, n=101) —
  the mean is pulled by observability data volume, which we must not anchor to; the *low* end ($32k) is the useful number.
- **Discounting that is normal:** 10–20% for annual commitment, **20–35% for multi-year**, and buyers anchoring to a
  budget ceiling get 15–25% below first proposal (*secondary* Vendr, Grafana). Published partner discounts in our
  adjacent market are 10/20/25% (Squarespace Circle, inherited 2026-11-20). Conclusion: a 10/15/20 multi-year ladder is
  *below* observed norms and should be safe; anything deeper than 25% destroys the $20k floor.
- **Pilot norms:** published trials are 14 days (Directus, Strapi, Duda, Airbyte), 45 days for enterprise (Portainer
  extended trial, 15 nodes), and 90 days + $150 credits (Temporal). **No vendor in this set publishes a paid pilot**, so
  a $6,000 creditable pilot is a choice, not a precedent. Evidence supports *time-boxed* pilots being normal, not paid ones.

## 5. Pricing the compliance / evidence feature

- **Vanta** — no public prices. Packaging is the signal: tiers are gated by **number of frameworks** and **number of
  questionnaires per year** (25 in Plus vs 144 in Professional), with Trust Center, security reviews and TPRM as add-ons;
  SSO/SCIM are platform-tier features, not add-ons. Secondary reports put a single-framework subscription at
  ~$7,500–$20,000/yr (low confidence) — i.e. **the evidence layer alone is priced like a mid-band product**.
- **Kosli** — the closest analogue to our attestation feature: custom quote, **annual contracts only**, price driven by
  "what you need to record and how long you need to retain", invoice **capped for the contract term**, SSO at Pro+,
  on-prem and **managed single-tenant** reserved for Enterprise, plus paid two-day compliance workshops and onboarding.
  This validates: (a) no public price, (b) volume+retention as the meter, (c) annual invoice with a cap clause.
- **Supabase / Airbyte** — compliance artefacts as tier gates, not metered features: SOC 2 + ISO 27001 reports at
  $599/mo Team; audit logging at Airbyte Pro. Nobody charges per audit or per attestation.
- **Chainloop / Sigstore** — not fetched this session (no verified page read); treated as unverified below.

Packaging implication: **do not meter attestations and do not charge per audit.** Include export in every paid tier
(it is the differentiator vs a plain deploy tool), and sell **retention years + auditor seats + signed bundles** as the
upgrade axis — exactly the Kosli axis, at a fixed annual price.

## 6. What kills deals at this price

- **No verified public data exists** on approval thresholds at $25k/$50k/$100k for private-company technical buyers.
  What *is* verifiable is market structure: $25,000/yr is where Grafana puts its enterprise floor, SSO and compliance
  artefacts are sold at $189–$599/mo, and self-hosted mid-market deals cluster at $25k–$100k. A $24k–$28k first invoice
  is therefore a *normal enterprise first purchase*, not an exception — that argues for keeping option A's total under
  $30k so it clears a single approver.
- **Security review is a real, priced gate, not a discount lever.** Vendors only sell security-review support at the top
  tier (Supabase "Custom Security Questionnaires" in Enterprise; Vanta's questionnaire automation capped at 25/yr below
  Professional). Buyers *will* run a review; budget engineer-days, not price cuts.
- **Support/SLA is the upsell path, not a discount path.** With Temporal at 10% of usage and premium support adding
  15–30% of TCV, trading SLA down (8×5 instead of 24/7) is the legitimate concession at $28k, and 24/7 is the reason to
  reach $60k.
- **Price sensitivity 20 vs 50 vs 100:** no public elasticity evidence was found. The defensible read is that the jump
  from $28k to $50k must be bought with *scope* (second deployment, 7-yr retention, auditor workspace, named engineer),
  because at $50k the buyer is comparing against a Grafana-sized platform line item, not against a $17/site website bill.

---

## Unverified / assumption

1. **Paid pilots.** No vendor in this set publishes one; the $6,000 creditable 45-day pilot is our design choice.
2. **$600/site/yr overage.** The only public per-site anchor is Duda at $168/yr (hosting/builder, not isolation +
   attestation). Our 3.6× premium is a positioning judgment. Inherited T7 work puts agency per-site retail at $15–25/mo.
3. **18–20% support line.** Supported only by a low-confidence aggregator norm (18–22%) and Temporal's 10%-of-usage
   floor. No primary self-hosted-infra support-percentage benchmark was found.
4. **"24/7 + named engineer" price.** No published number anywhere in the set; C's bundled $60k is inferred from
   top-tier-only availability plus Vendr's 15–30% premium-support uplift.
5. **Procurement thresholds** ($25k/$50k/$100k sign-off levels) — no source found; §6 reasons from market structure.
6. **ACV distribution for 1–3 person vendors.** Vendr's dataset is weighted to companies with procurement functions; its
   $100,506 Grafana median almost certainly overstates what a 3-person vendor can charge.
7. **HashiCorp/IBM, Payload, Medusa, Backstage, Chainloop, Drata** — not read this session (hashicorp.com returned a
   Vercel bot checkpoint; the rest were out of fetch budget). No HashiCorp per-core figure is asserted above; the
   "per core" row is Airbyte's capacity unit only.
8. **Vanta/Drata/Kosli actual dollar prices** — all three are quote-only; the $7,500–$20,000 Vanta range is secondary
   and low confidence.
9. **Elasticity at $20k vs $50k vs $100k** — unmeasured. Our tier jump is a hypothesis to test on the first 5 deals,
   not a finding.
