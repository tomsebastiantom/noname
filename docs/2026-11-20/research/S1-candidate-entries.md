# S1 — Candidate market entries: longlist and scoring (synthesis pass 1)

**Date:** 2026-11-20 · **Owner:** synthesis agent (agent-15) · **Parent:** [`MARKET-ENTRY-ANALYSIS.md`](../MARKET-ENTRY-ANALYSIS.md) §5
**Status:** pass 1 of the synthesis. This file is a longlist with a score, a tier, and a falsification test per candidate.
It is **not** a recommendation and it does not edit the canonical document.
**What a candidate is here:** a `(buyer, pain, wedge, motion, price)` tuple that could be sold next quarter — not a feature,
not a capability, not a market. A capability becomes a candidate only when a named buyer would sign something.

---

## 0. Input read status (what was partial)

All seven track files exist and none is truncated — every one ends with a source list and an
`Unverified / assumption` section. **Partiality here means coverage, not corruption.** Stating it precisely matters
because this pass ranks candidates by evidence, and three tracks carry gaps that would move scores.

| Input | Read | Completeness | Material gaps that limit this pass | Confidence carried |
|---|---|---|---|---|
| [`T1-ai-builders.md`](T1-ai-builders.md) | full (295 lines) | **partial coverage** — 18 of 21 players read from their own pricing page | **Webflow, Wix Studio, GoDaddy Airo were blocked (fetch failure / >2 MB / 403)**; Softr, Durable, Nordcraft price numerals did not render. T1 states this in its own tooling note (Firecrawl `429`). | high where read; **low on Webflow/Wix/GoDaddy** |
| [`T2-funding-outcomes.md`](T2-funding-outcomes.md) | full (320 lines) | complete pass 1 | Many rows are aggregator-only (Sacra, Tracxn, PitchBook) and marked low. No ARR, churn, NRR or gross margin for anyone. One widely-circulated "graveyard" list is **self-declared composite fiction** (T2 §Method, catch #2). | high on primary rounds; **low on multiples** |
| [`T3-cms-incumbents.md`](T3-cms-incumbents.md) | full (331 lines) | first pass, complete for what it read | Wix, Payload pricing, Acquia and WordPress VIP numbers unread; **no agency survey, rate card or interview was obtained** — the "what agencies are missing" section is structural inference, labelled as such. | high on gating pattern; **low on agency sentiment** |
| [`T4-commerce-whitelabel.md`](T4-commerce-whitelabel.md) | full (390 lines) | **strongest file** — verification pass 2, 41 claims re-verified, 11 corrected | §5 (Bubble/Softr/Glide) is **pass-1 carry-over, not re-verified** (JS-rendered pages). BigCommerce "max 8" storefronts ambiguous (additional vs total). Duda per-site rate + SSO placement not extractable. | high; med in §5 |
| [`T5-genui-standards.md`](T5-genui-standards.md) | full (210 lines) | complete pass 1 | Open-JSON-UI unverifiable; whether ChatGPT is an MCP Apps host is **contested** (OpenAI says yes, MCP client matrix omits it); UCP "embed business checkout" depth not read. | high on specs; med on adoption |
| [`T6-governance-trust.md`](T6-governance-trust.md) | full (303 lines) | pass 2, the decisive competitive file | **No procurement questionnaire obtained. No agency lost-deal or breach evidence** (its own Q4). In-repo gate/audit claims carried from pass 1, not re-read in code. | high on competitor behaviour; **low on buyer behaviour** |
| [`T7-buyer-pricing-gtm.md`](T7-buyer-pricing-gtm.md) | full (373 lines) | pass 2 via a `curl --resolve` workaround (bridge broken) | Bubble, Contentful, Storyblok, Glide, WP Engine unread. **No per-location list price found for multi-location platforms.** Squarespace/Shopify/Wix served non-USD (geo). | high on the ladder; med on segments |

Also read: [`MARKET-ENTRY-ANALYSIS.md` §1](../MARKET-ENTRY-ANALYSIS.md) (as-built inventory),
[`DIFFERENTIATION-WITH-EXAMPLES.md`](../../2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md) (design/reference, not
implementation proof — its own header says so), and
[`AUTHORITATIVE-ROADMAP-CURRENT.md`](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md) (code truth to 2026-10-04,
plus the P0 gaps: **no Cloudflare deploy, no real external Stripe webhook**).

**Capability status I checked directly in the checkout, because every "why us" below depends on it.** I read the
implementation docs, not the marketing inventory: tenant provisioning + offboard/purge is **implemented and verified
live** ([TENANT-PROVISIONING-RFC](../../2026-11-12/TENANT-PROVISIONING-RFC.md)); permission projection is
**implemented locally, 11/11 browser checks** ([PERMISSION-PROJECTION-RFC](../../2026-11-16/PERMISSION-PROJECTION-RFC.md));
gate verdict and rollout refusal are **implemented 2026-11-12** ([GATE-VERDICT](../../2026-11-12/GATE-VERDICT.md));
cross-org audit + NDJSON export is **implemented 2026-11-12** ([PLATFORM-AUDIT](../../2026-11-12/PLATFORM-AUDIT.md)).
Two things are **not** implemented and this pass prices accordingly: there is **no billing/subscription/metering
domain** (I listed the server domains; `webhooks/subscriptions` is webhook delivery, not billing), and the release
record's artifact-digest/retention half is design-level per T6's player table.

**Two housekeeping flags.** (1) Every price below is **list price, 2026-11-20**, and several vendors geo-serve:
T1 read Squarespace in CAD, T4/T7 also got CAD from Squarespace and Shopify, and T1's Base44/Replit/Lovable figures
are USD. Do not compare across rows without checking currency. (2) T1 and T6 both hit the Firecrawl keyless limit;
I re-read two live pages today (Vendasta pricing + Vendasta Vibe) and those are the only **new** primary evidence in
this file beyond the tracks — marked as such.

---

## 1. The four facts that constrain every candidate

These are not my opinions; they are the load-bearing conclusions of the tracks, and each candidate below is scored
against them.

1. **Generation is free and bundled.** Base44 sells an unlimited number of full-stack apps from **$16/mo**
   ([T1 F2](T1-ai-builders.md)); Shopify put prompt-to-store inside **$39/mo Basic** and lets an agent build a store
   *before signup* ([T4 §1](T4-commerce-whitelabel.md)); Thesys charges **$0.001–0.002 per generated UI call** and
   json-render ships **41 components free with code export** ([T5 F3/F1](T5-genui-standards.md)). Any candidate whose
   wedge is "we generate it" is dead on arrival.
2. **Governance is a tier upsell, not a SKU.** Across six verified vendors, approval + audit + SSO cluster at the top
   tier and nobody sells them as a line item (T6 F4.9). Lovable ships auto-scan, publish blocking, separate
   edit/approve/publish permissions and a CSV audit export **already**; AIUC-1 certification is held (T6 F4.1–F4.5).
3. **The one verified absence is per-tenant release control.** After re-checking, T4 narrowed its claim: Shopify
   *does* ship scheduled rollouts and rollback, but **store-scoped**; "nobody sells per-tenant rings, tenant pinning
   and per-tenant rollback across a fleet" survived verification as a true absence — with the honest caveat that
   absence-of-evidence from public pages is **not proof** (T4 §6, low confidence). T1 independently found no player
   selling "one spec → N isolated tenants → gated releases → per-tenant audit" (T1 F4).
4. **The price ladder is bimodal, and the middle is empty.** Verified retail for a professional site is **$15–25/mo**;
   an editor seat is **$39/mo**; a platform/tenant is **$999–$2,500/mo** (T7 F2, F9). Our own `$99` tier sits 4× above
   the site price and 1/10th of the tenant price — "a band with no buyer" (T7 F9). **Every price hypothesis below is
   therefore either $15–50 (retail-shaped) or $500–2,500 (platform-shaped). The only two candidates that still quote a
   `$99` entry (C9, C16) are both scored **NO** — the same finding, restated.

---

## 2. Candidates

Seventeen candidates. Each carries an **evidence grade**: **A** = multiple primary sources, dated, current;
**B** = one primary source plus corroboration, or a primary source with an admitted gap; **C** = the case rests on
absence-of-evidence or inference and a single demo could falsify it.

---

### C1 — Per-tenant delivery platform for agencies and multi-client studios
**Grade B · Tier: NOW**

- **Buyer:** founder or delivery/ops partner at a studio running **20–200 client sites** (T7 F1 agency row; T4 §3
  shows they buy $16–35/mo workspaces and sell $999–$150,000 projects).
- **Pain in one sentence:** when one bad deploy or one over-broad role hits, it hits **every client at once**, and the
  agency cannot show a client's auditor who approved what.
- **Wedge:** provision a *tenant* (not a site) with its own admin, domain, isolated data, release pointer, gate verdict
  and tenant-scoped audit — plus a client-visible audit view the agency can hand over.
- **Why us (named capability):** tenant create → ready → offboard → delete → purge is **implemented and verified live**
  ([TENANT-PROVISIONING-RFC](../../2026-11-12/TENANT-PROVISIONING-RFC.md)); per-tenant release pointer + promote/rollback
  ([RELEASE-CONTROL-SUMMARY](../../2026-11-07/RELEASE-CONTROL-SUMMARY.md)); rollout that refuses a tenant whose gate is
  `block`/`unverified`/`missing` ([GATE-VERDICT](../../2026-11-12/GATE-VERDICT.md)); tenant-visible + platform audit with
  NDJSON export ([PLATFORM-AUDIT](../../2026-11-12/PLATFORM-AUDIT.md)).
- **First 10:** the T7 §F7 sprint — 20 warm names, 10 discovery calls quoting the benchmark numbers back at them
  ($15–25/site, $39/seat, $999/dataset), 3–5 concierge design partners live on real domains, published price at day 60,
  convert at day 90. Channel entry, not self-serve: median free-to-paid is **8%** (T7 F6), so self-serve cannot produce
  ten platform customers in a quarter.
- **Price hypothesis:** **$499–$999/mo platform fee + $19–$49/tenant/mo, 20–25% published partner discount.**
  Comparables: BigCommerce multi-storefront **$30/$50/$100 per storefront, capped at 8** (T4 §1, high);
  Kinsta Agency **$170/mo + $30/site** (T7 F2, med — promo live); Duda White Label **$149/mo incl. 4 sites** (T4 §4, high);
  Vendasta **$999 minimum covering 6 businesses** ≈ $166/location (re-read 2026-11-20, high).
- **Falsification (cheap, 1 week):** 10 agency calls. If **≥7 say "we just run separate Webflow/Bubble sites and it is
  fine"**, the pain is ours, not theirs. Secondary kill: if ≥6 cannot state a per-unit price they pay today, they are not
  buying capacity, they are buying hours.
- **Erased if:** Lovable or Base44 ships a **tenant/provisioning API with per-tenant release pointers** at Pro/Business
  price; or Webflow's Team platform ($2,500/mo) adds per-site approval rings. Both are single-sprint features for them
  (see §5).
- **Evidence:** [T4 §6, §7](T4-commerce-whitelabel.md) (per-tenant checklist, high on gating) · [T1 F4](T1-ai-builders.md)
  (agency programmes are commercial, not operational) · [T7 F4, F7](T7-buyer-pricing-gtm.md) · [T3 §3](T3-cms-incumbents.md)
  (Webflow agencies list $999–$150k projects). **Absence claim is low confidence** — T4 says so explicitly.

---

### C2 — Franchisor / brand-portfolio tenant delivery (centrally controlled, locally operated)
**Grade B− · Tier: NEXT**

- **Buyer:** franchisor brand ops (20–5,000 locations) or a multi-brand portfolio owner; franchisees fund it through
  local marketing fees (T7 F1).
- **Pain in one sentence:** every location needs its own site, local pricing and local content, but brand, offers and
  permissions must stay centrally controlled — and "copy the project" breaks at about tenant 30.
- **Wedge:** tenant-per-location with corporate/franchisee/staff role projection, per-tenant release rings so a local
  promo can ship without a global deploy, and a corporate-level audit stream across the fleet.
- **Why us:** permission projection computes a capability table **per session, server-side, with dropped-component
  reporting and a `no_access` fallback** ([PERMISSION-PROJECTION-RFC](../../2026-11-16/PERMISSION-PROJECTION-RFC.md)) —
  that is exactly the corporate→franchisee hierarchy that T4 §6 lists as "no permission projection at the tenant edge"
  (med). Plus the C1 tenant/release/audit stack, and edge personalization for per-market variants
  ([EDGE.md](../../2026-10-31/EDGE.md)).
- **First 10:** 3 franchisor calls + one franchise disclosure document to establish who signs and whether per-location
  fees are collectible (T7 Q5), then 2 pilots on a franchisee subset. Do **not** lead with this — the cycle is 3–9
  months (T7 F1, assumption A4).
- **Price hypothesis:** **$1,000–$2,500/mo platform + $15–$40/location/mo, corporate contract.**
  Comparables: Vendasta Custom Enterprise — its own page targets "franchise networks, multi-location systems and
  software companies" at a custom minimum, with AI products **billed per location** (re-read 2026-11-20, high);
  Sanity **$999/mo per dataset** (T7 F2, high) as the per-isolated-boundary anchor; BigCommerce capped at 8 storefronts
  (T4 §1). **No verified per-location list price exists** for multi-location SEO/platform vendors (T7 A9) — this price is
  anchored, not observed.
- **Falsification (cheap, 2 weeks):** ask 5 franchisors what they pay **per location per month** today. If the answer is
  "it is inside the agency retainer", the buyer is the agency (C1) and this candidate collapses into it.
- **Erased if:** Wix Enterprise's "Partner Network Websites" (already sold: "give partners branded sites they manage
  locally while you keep control", T4 §4) adds per-partner release control; or Vendasta Vibe matures past **Beta** and
  ships persistent per-tenant data — its page currently says persistent storage is **"Coming Soon"** and external data
  means "connect your Supabase" (re-read 2026-11-20).
- **Evidence:** [T4 §4, §6, §8](T4-commerce-whitelabel.md) · [T7 F1, Q5](T7-buyer-pricing-gtm.md) · new:
  [vendasta.com/pricing](https://www.vendasta.com/pricing/) and [vendasta.com/vibe](https://www.vendasta.com/vibe/)
  (read 2026-11-20, high for the claims, low for Vibe's depth).

---

### C3 — The release record for operators who ship their own server, worker and migrations
**Grade B+ · Tier: NOW (hedge / the sharper claim)**

- **Buyer:** the **platform or security owner** who must answer a client questionnaire about an app *their* company
  deployed — agency technical lead, platform engineer, or the "person accountable for security" that Lovable's own
  enterprise post describes (T6 F4 answer 1).
- **Pain in one sentence:** the builder can tell you what it published from its platform; **nobody can prove what you
  actually shipped** — server image, worker, migrations, config — under one approved release.
- **Wedge:** one immutable release id binding client bundle + server image + worker + migration set + config, with the
  gate verdict, the named approver, and an exportable record — the artifact set a builder structurally refuses to see.
- **Why us:** this is the release record as built ([RELEASE-CONTROL-SUMMARY](../../2026-11-07/RELEASE-CONTROL-SUMMARY.md)),
  with three-valued gate verdicts including a **recorded human acknowledgement for `unverified`**
  ([RFC-RELEASE-GATE](../../2026-11-07/RFC-RELEASE-GATE.md), [GATE-VERDICT](../../2026-11-12/GATE-VERDICT.md)) and a
  SIEM-ingestible NDJSON audit export ([PLATFORM-AUDIT](../../2026-11-12/PLATFORM-AUDIT.md)). The quotable wedge is the
  competitor's own FAQ: Lovable *"does not clone customer Git repositories, access application code inside your
  environments, or require internal CI/CD access… does not deploy agents inside customer production environments"*
  ([lovable.dev/security](https://lovable.dev/security), T6 F4.10, high).
- **First 10:** 3 CISO/AppSec conversations **with both artifacts side by side** (a Lovable publish log vs our release
  record) — T6 Q3 is the entire thesis and costs ten interviews. Then 3–5 design partners who already run CI and have
  been asked the AI-code questionnaire.
- **Price hypothesis:** **a business-tier line item at $500–$1,500/mo**, not a SKU — because every verified vendor
  monetises governance as a tier upgrade (T6 F4.9). Comparables: Langfuse gates audit logs at **$2,499/mo** (T6 F2, high);
  LaunchDarkly requires **Enterprise** for mandatory approvals (high); Vanta publishes **no price** (high that none is
  published).
- **Falsification (cheap, 2 weeks):** show both artifacts to 3 security buyers. If they say "the builder's log is fine",
  dead. Second kill: if the first real questionnaire asks only "is code AI-generated and human-reviewed?" — an org-level
  answer, not an artifact-level one — the record is a feature, not a purchase (T6 Q2).
- **Erased if:** Base44's **Compliance API** ("see every app, AI agent, integration and member") extends to
  customer-deployed artifacts — it cannot without the same CI/CD access Lovable disclaims, so this is the *most*
  bundling-resistant candidate; but a GRC incumbent (Vanta/Drata) moving from org controls to per-release records would
  erase it faster than a builder would.
- **Evidence:** [T6 F4.10, F5, "So what"](T6-governance-trust.md) · [T2 F7](T2-funding-outcomes.md) (control planes get
  bought: Statsig $1.1B, Braintrust $80M at $800M, Vanta $4.15B) · [T4 §6](T4-commerce-whitelabel.md).

---

### C4 — White-label client handover for studios (the same stack, sold as "hand it over cleanly")
**Grade B · Tier: NOW — but as an *offer inside C1's motion*, not a second GTM**

- **Buyer:** studio owner who builds for clients and then must get out of the way (T3 §3: agencies buy cheap seats and
  sell expensive projects).
- **Pain in one sentence:** handover today is a billing-ownership transfer plus a client who cannot safely change their
  own site, with no per-client audit trail to hand over and no clean way to take it back.
- **Wedge:** client gets a tenant with its own admin, roles and audit; the studio keeps an operator view; offboarding is
  a defined, reversible, audited sequence rather than a support ticket.
- **Why us:** the lifecycle is built as a *sequence that refuses to run out of order* (offboard → delete → purge, each
  returning `409` naming the current status, with the audit row written to the **platform** stream because the tenant's
  own stream disappears on purge) ([TENANT-PROVISIONING-RFC](../../2026-11-12/TENANT-PROVISIONING-RFC.md)); invites and
  the operator console exist ([PLATFORM-CONSOLE](../../2026-11-12/PLATFORM-CONSOLE.md)).
- **First 10:** same calls as C1 — ask the studio to describe **the last handover** and what went wrong. Offer: "give your
  client an admin console and an audit trail, keep the operator view."
- **Price hypothesis:** **$149–$499/mo per studio + $19–$29/client tenant**, undercutting the white-label ladder while
  including audit. Comparables: Duda White Label **$149/mo annual, 4 Core projects** (T4 §4, high); Vendasta **$99
  minimum, 1–2 businesses**, white-label portal only from **$499** (re-read 2026-11-20, high); Wix Studio handover is
  "transfer of billing ownership" (T4 §4, high).
- **Falsification:** ask 10 studios "what do you hand the client at the end?" If ≥7 answer "an email and a login", they
  do not perceive a handover product — the value is C1 (capacity), not C4 (handover).
- **Erased if:** Webflow/Wix ship a client-visible audit + per-client role set at agency price. Wix already has
  "role-based permissions, version history and reversible edits" plus billing-ownership handoff (T4 §4, high) — the
  remaining gap is only **tenant-scoped audit**, which is thin.
- **Evidence:** [T4 §4](T4-commerce-whitelabel.md) · [T3 §3](T3-cms-incumbents.md) · [T4 §6 reseller checklist —
  per-tenant admin exists at Vendasta, SSO only at Custom](T4-commerce-whitelabel.md).

---

### C5 — Sell the spec/tenant layer as infrastructure to other SaaS vendors (OEM / embedded)
**Grade B− · Tier: NEXT**

- **Buyer:** product lead at a vertical SaaS or ISV that must put multi-tenant site/page/app building **inside its own
  product** (T7 F1 "vertical SaaS operators"; T4 §8 "vertical SaaS that must embed site-building").
- **Pain in one sentence:** building multi-tenant rendering + permissions + releases + audit is 6–12 months of
  engineering they would rather not own, and their current answer (Duda for SaaS) is sales-led and API-gated.
- **Wedge:** the layout-document IR + permission projection + tenant provisioning as an embeddable layer, invisible to
  their customers.
- **Why us:** the IR is real and boring — layout document → edge schema → json-render with a flat props contract and a
  catalogue ([LAYOUT-CATALOGUE-RFC](../../2026-11-16/LAYOUT-CATALOGUE-RFC.md),
  [skills/spec-driven-ui](../../../skills/spec-driven-ui)); tenant creation is an API with 202/status
  ([TENANT-PROVISIONING-RFC](../../2026-11-12/TENANT-PROVISIONING-RFC.md)); the permission projection is server-side
  ([PERMISSION-PROJECTION-RFC](../../2026-11-16/PERMISSION-PROJECTION-RFC.md)). T7 calls OEM "strong and underrated"
  (F6): no brand competition, no end-user support burden.
- **First 10:** 5 ISV product leads, founder-to-founder. Qualify on one question: "is your alternative six months of
  your own engineering, or is it Duda?" Only the first is a buyer (T7 F6 rule of thumb).
- **Price hypothesis:** **$2,000–$5,000/mo annual licence + $10–$25/embedded tenant.** Comparables: Duda for SaaS
  (White Label $149/mo list, API + SSO gated to Custom quote — T4 §4, high); Hygraph multitenancy at Enterprise
  (T3 §2); Retool's builder/internal-user split shows buyers already budget embedded app infrastructure (T7 F6).
- **Falsification:** 5 ISV calls. If ≥3 say "we would use json-render (free) plus our own tenancy", the value is the
  tenancy, and they will build it. **Also falsified today by our own packaging gap:** there is no SDK, no licensing
  model, no metering domain — this is a 2–3 month packaging project before the first demo is even honest.
- **Erased if:** Vercel ships json-render + a tenancy story; or Duda opens its API/SSO below Custom. Both are
  *distribution* moves they can make.
- **Evidence:** [T7 F1, F6](T7-buyer-pricing-gtm.md) · [T4 §8](T4-commerce-whitelabel.md) · [T5 F1](T5-genui-standards.md)
  (json-render is the substitute, free, 41 components, code export).

---

### C6 — Compliance at SMB price: SSO + tenant-scoped audit + billing pass-through on a self-serve tier
**Grade B · Tier: LATER**

- **Buyer:** 20–200 person company running client portals or a small network; ops lead, not a CISO.
- **Pain in one sentence:** the three controls they need — SSO, tenant-scoped audit, and being merchant of record for
  their own clients — are each individually gated behind a quote somewhere.
- **Wedge:** ship the configuration nobody lists, at a published price.
- **Why us:** SSO/identity is ZITADEL-backed with org-bound machine identities
  ([RELEASE-CONTROL-SUMMARY](../../2026-11-07/RELEASE-CONTROL-SUMMARY.md) invariants); audit stream + NDJSON export is
  implemented ([PLATFORM-AUDIT](../../2026-11-12/PLATFORM-AUDIT.md)); **billing pass-through is not built** — there is no
  billing domain in the server, so this candidate carries a build dependency that the others do not.
- **First 10:** would have to come from the same agency channel, which makes it a variant of C1 rather than a segment.
- **Price hypothesis:** **$299–$799/mo, controls included at base.** Comparables: Softr Business **$329/mo** with SSO/SCIM/
  audit only at Enterprise (T4 §5, **med — pass-1 carry-over**); Glide Pro **$125/mo**, publishing approval + audit at
  Enterprise (T1 F2, high); Vendure SSO + audit at **Scale €2,499/mo** (T4 §1, high). This is the arbitrage T4 §"So what"
  wedge #2 names.
- **Falsification:** ask 10 Softr/Glide-class buyers to show the invoice and whether SSO is on it. If SSO is already
  bundled at their price, the configuration is not scarce — and T6's absorption finding says it is being bundled fast.
- **Erased if:** Softr or Glide moves SSO to Business, or an AI builder includes SSO at $50 (Lovable already does at
  Business **$50/mo** — T6 F4.4, high). **This is the candidate most exposed to bundling.**
- **Evidence:** [T4 §6, §7](T4-commerce-whitelabel.md) · [T6 F4.9](T6-governance-trust.md) · [T1 F2](T1-ai-builders.md).

---

### C7 — Governance and release plane across a heterogeneous fleet of AI-built apps
**Grade C · Tier: LATER**

- **Buyer:** IT/platform owner at a company where non-engineers built 50–500 apps on *several* different builders
  (the buyer T6 says is real and named, with a documented sprawl problem: **1 in 5 organisations** build on
  vibe-coding platforms, and 16,326 Supabase databases were found world-readable — T6 F1.1, F1.5, high).
- **Pain in one sentence:** nobody has an inventory of what exists, who can publish it, or how to roll one back.
- **Wedge:** catalogue heterogeneous AI-built apps, gate their releases, and produce one audit stream.
- **Why us:** the inventory + gate + audit primitives exist for *our* tenants (tenant directory, gate verdict, platform
  audit). For other builders' apps they do not — this requires integrations we have not built.
- **First 10:** unknowable without a discovery motion; there is no channel.
- **Price hypothesis:** **$10–$25/app/mo, floor $500/mo.** Comparables: Retool Business **$50/builder + $15/internal
  user** (T7 F2, high); Glide Enterprise (custom); Lovable Enterprise (undisclosed).
- **Falsification:** ask 10 platform owners "how many builders are in use?" If the answer is one, the fleet is a
  fiction and C3 (own-stack record) is the real product.
- **Erased if:** **every** major builder ships a compliance/visibility API — Base44 already ships one
  ([base44.com/blog](https://base44.com/blog), T1 F5, high). This candidate is *most* likely to be erased by exactly the
  vendors it needs to integrate with.
- **Evidence:** [T6 F1, F4, F5](T6-governance-trust.md) · [T1 F5](T1-ai-builders.md) · [T2 F6](T2-funding-outcomes.md).

---

### C8 — Regulated segment requiring provable human-in-the-loop before publish
**Grade B− · Tier: LATER (blocked on SOC 2)**

- **Buyer:** quality/compliance lead in financial services, healthcare-adjacent, or public sector; the person whose name
  is on the sign-off.
- **Pain in one sentence:** an auditor asks *who approved this screen, in what state, and can you prove it* — and the
  answer is a screenshot in a ticket.
- **Wedge:** gate verdict with a **recorded human acknowledgement for `unverified`**, approval bound to a release id,
  retention and export; migration policy that blocks destructive DDL
  ([RFC-RELEASE-GATE](../../2026-11-07/RFC-RELEASE-GATE.md),
  [RELEASE-CONTROL-SUMMARY](../../2026-11-07/RELEASE-CONTROL-SUMMARY.md) D16).
- **Why us:** the three-valued gate (`pass` / `block` / `unverified` with `checks_version_mismatch` degradation) is
  genuinely uncommon — a pass against a different checks catalogue is **not** treated as a pass
  ([GATE-VERDICT §2](../../2026-11-12/GATE-VERDICT.md)). That is an auditor-shaped distinction.
- **First 10:** cannot start until we hold SOC 2 Type II; T6 F3 says Type I does not satisfy a serious review. One
  auditor conversation sets the observation window (T6 Q7).
- **Price hypothesis:** **$1,500–$5,000/mo.** Comparables: Appsmith Enterprise **$2,500/mo for 100 users** (T1 F2, high);
  Langfuse Enterprise **$2,499/mo** (T6 F2, high); Vanta demo-gated (no public price).
- **Falsification:** the cheapest kill is a single procurement answer: "send your SOC 2 Type II". We cannot, so the
  candidate is blocked, not disproven.
- **Erased if:** **not** the EU AI Act — Annex III high-risk slipped to **2 Dec 2027** and Annex I to **2 Aug 2028**
  (T6 F3, high; Gibson Dunn). Any deck that sells this on "the Act forces it this year" is falsifiably wrong in the room.
- **Evidence:** [T6 F3, F5](T6-governance-trust.md) · [GATE-VERDICT](../../2026-11-12/GATE-VERDICT.md).

---

### C9 — Commerce operations layer for agent-built storefronts
**Grade C · Tier: NO (as an entry); possible OEM module later**

- **Buyer:** merchant whose storefront an agent generated, or the agent platform that generated it.
- **Pain in one sentence:** an agent can produce a storefront in minutes and then cannot run a refund, a cancellation, an
  inventory decrement, or a reconciliation.
- **Wedge:** order operations, refunds, inventory transactions, reconciliation — the unglamorous half.
- **Why us:** checkout through to a projected order with immutable Evidence records is verified
  ([AUTHORITATIVE-ROADMAP](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md) "Checkout reliability — complete";
  [ORDERS-ADMIN](../../2026-09-12/ORDERS-ADMIN-IMPLEMENTATION.md)) — **but the Orders admin is read-only** and
  cancellation/refund/fulfilment/inventory are explicitly deferred (roadmap P1 item 5).
- **First 10:** none plausible; Shopify is the default and it is $39/mo with checkout attached.
- **Price hypothesis:** **$99–$299/mo** — and it loses on price to Shopify Basic **$39** and Medusa Cloud **$29**
  (T4 §1, high).
- **Falsification:** ask 5 merchants whether they would move commerce off Shopify for a better *operations* layer. If
  zero would, the layer has no entry point — it is a feature of whoever owns checkout.
- **Erased if:** already erased. Shopify ships Canvas + Sidekick + scheduled rollouts + a change log at **$39/mo**
  ([shopify.com/editions/fall2026](https://www.shopify.com/editions/fall2026), T4 §1, high), and **ACP states plainly
  that "agents render the checkout UI"** ([agenticcommerce.dev/docs](https://www.agenticcommerce.dev/docs), T5 F4, high)
  — in the agent surface our layout is displaced entirely.
- **Evidence:** [T4 §1, §7](T4-commerce-whitelabel.md) · [T5 F4, F6](T5-genui-standards.md) ·
  [roadmap P1 — deferred order operations](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md).

---

### C10 — Vertical SaaS kit ("your industry, pre-built")
**Grade C · Tier: LATER**

- **Buyer:** founder building "Shopify for [vertical]" — clinics, trades, venues.
- **Pain in one sentence:** they rebuild tenant admin, roles, releases and commerce for every vertical, and the vertical
  features their customers actually need (bookings, tax, compliance) are the part they cannot shortcut.
- **Wedge:** a pre-built vertical kit: catalogue + tenant model + checkout + admin, with the vertical's content types.
- **Why us:** 11 Commerce catalog components, tenant model, checkout adapter boundary, CMS
  ([roadmap](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md)). T7 calls this "highest willingness to pay per unit of
  our work" but flags the missing vertical depth.
- **First 10:** founder-to-founder; 2–8 week cycle (T7 F1). The blocker is that we have **no bookings, no tax, no
  shipping rates** — the feature parity floor in
  [DIFFERENTIATION-WITH-EXAMPLES.md](../../2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md) lists these as *minimum bar*,
  and the doc is explicitly design/reference, not proof.
- **Price hypothesis:** **$12k–$120k/yr** (T7 F1 derived band) = platform fee + per tenant at the Sanity **$999/dataset**
  anchor (T7 F2, high).
- **Falsification:** 5 vertical founders. If they say "we would use Medusa + Next.js", we are a worse Medusa.
- **Erased if:** Medusa/Vendure extend into vertical kits; or a vertical incumbent bundles it.
- **Evidence:** [T7 F1, F6](T7-buyer-pricing-gtm.md) · [T4 §1](T4-commerce-whitelabel.md) ·
  [roadmap P3](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md).

---

### C11 — Multi-market / localisation delivery
**Grade C · Tier: LATER**

- **Buyer:** a brand entering N markets, or an agency delivering locale variants.
- **Pain in one sentence:** each market becomes a copy of the site, and brand, pricing and layout drift apart within two
  quarters while translators keep breaking composition.
- **Wedge:** tenant-per-market with locale-aware catalogue, per-market release rings, and a shared corporate permission
  projection.
- **Why us:** tenant model + enabled-locale resolution in the storefront read path
  ([roadmap 2026-10-04](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md)) + edge personalization + permission
  projection. Released-per-market is a genuinely different shape from "another locale folder".
- **First 10:** comes through C1/C2 accounts, not a separate motion.
- **Price hypothesis:** **$19–$49 per market tenant/mo.** Comparables: Framer locale **+$20/mo** (T7 F2, high);
  Webflow Localize **$9/mo**, Advanced **$29/mo** (T7 F2, high); Shopify Markets bundled. **The add-on price is $9–29 —
  it anchors the whole idea low.**
- **Falsification:** ask 5 brands with 3+ locales whether locales are modelled as tenants or as pages in their current
  platform. If "pages", they will not pay per-tenant for it.
- **Erased if:** Webflow/Framer make localisation a cheap add-on with per-locale permissions — one tier change.
- **Evidence:** [T7 F2](T7-buyer-pricing-gtm.md) · [T1 F2](T1-ai-builders.md).

---

### C12 — Content-ops CMS replacement with agent authoring
**Grade B− · Tier: LATER (as a wedge into C1, not a product)**

- **Buyer:** VP marketing / head of digital at 50–500 staff (T7 F1).
- **Pain in one sentence:** safe composition — approvals, releases, rollback, roles — is priced at **$2,500/mo** or a
  custom quote, so the mid-market either hand-rolls git+staging or files a ticket for every change.
- **Wedge:** one release object containing **a new page type and a new app screen**, revertible in one action, with the
  audit trail a client's auditor accepts (T3's unclaimed cell).
- **Why us:** the release object exists and binds page *and* app artifacts
  ([RELEASE-CONTROL-SUMMARY](../../2026-11-07/RELEASE-CONTROL-SUMMARY.md)); non-technical composition via layout document
  + visual editor ([VISUAL-EDITOR docs](../../2026-08-01/VISUAL-EDITOR-BUILD-PLAN.md)); CRDT collab with agent peer
  ([E3](../../2026-08-06/E3-LIVE-CRDT-COLLAB-IMPLEMENTATION.md)).
- **First 10:** would be sold by the same channel as C1; a mid-market direct sale needs SOC 2 posture we lack (T7 F1:
  "possible, crowded").
- **Price hypothesis:** **$300–$1,000/mo**, undercutting Webflow Team by 3–10× (T3 "So what", price hypothesis not
  evidence). Comparables: Webflow Team **$2,500/mo annual** (high); Prismic gives releases + revision history **free**
  (T3 §2, high); Storyblok releases gated to Premium/Elite (T3 §2, high).
- **Falsification:** 5 mid-market marketing buyers. If they say "our agency handles publishing", there is no platform sale
  — only a channel sale, i.e. C1 again.
- **Erased if:** Webflow moves publishing workflows below Team, or Prismic/Storyblok ship approvals self-serve. Prismic
  already gives releases on free — **the safety half is being commoditised from below**, which is why T3 says do not enter
  as a CMS.
- **Evidence:** [T3 §2, §3, "So what"](T3-cms-incumbents.md) · [T7 F1](T7-buyer-pricing-gtm.md).

---

### C13 — Agent-as-collaborative-peer for content teams
**Grade C · Tier: NO as an entry — bundle it (high score, feature shape)**

- **Buyer:** content/marketing team lead.
- **Pain in one sentence:** the only editing surface for an AI-built site is a credit-metered chat box that can silently
  rewrite structure, while the person accountable for the page is not the person typing prompts.
- **Wedge:** agent proposes, human disposes — agent edits the live document as a collab peer with approve/reject/undo,
  and non-technical staff edit copy/layout without spending credits.
- **Why us:** Yjs/Automerge rooms, remote cursors, agent-as-collaborator with approve/reject/undo are **already built**
  ([E3-LIVE-CRDT-COLLAB-IMPLEMENTATION](../../2026-08-06/E3-LIVE-CRDT-COLLAB-IMPLEMENTATION.md);
  [DIFFERENTIATION §6](../../2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md) — design/reference).
- **First 10:** none as a standalone sale; it is a reason to keep C1's tenant after month two.
- **Price hypothesis:** **$10–$20/editor seat.** Comparables: Framer content editor **$10/mo** (T7 F2, high); Webflow
  full seat **$39/mo** (high). **This is a seat-priced feature, and seats are the cheapest thing in the market.**
- **Falsification:** ask 10 teams whether an agent in their editor changes a purchase decision. If no, it is retention
  glue.
- **Erased if:** Lovable's separate edit/approve/publish permissions plus its publish-time scan already deliver the
  *governance* half at **$50/mo** (T6 F4.2, F4.4, high); Framer already sells the *non-technical editing* half at $10.
  The candidate is sandwiched **today**.
- **Evidence:** [T1 F4](T1-ai-builders.md) · [T6 F4.4](T6-governance-trust.md) · [T7 F2](T7-buyer-pricing-gtm.md).

---

### C14 — Orphaned-platform migration ("bring your stranded apps somewhere with releases and an audit trail")
**Grade C · Tier: LATER (opportunistic lead-gen, not a motion)**

- **Buyer:** ops/IT lead whose business-critical apps sit on a platform that is being de-funded or retired.
- **Pain in one sentence:** the builder is going away and the apps are not, and there is no export path, no audit trail
  and no rollback.
- **Wedge:** import + tenant model + release/audit — "your app survives the platform".
- **Why us:** tenant provisioning + release + audit exist; **an importer does not.** Bubble also blocks JSON export and
  will not let agency apps go live until ownership transfers (T4 §3, high) — the stranded base is real but fenced.
- **Why now, specifically:** Bubble announced layoffs **2026-11-17** with no number disclosed (T2 F4, med) and Microsoft
  retires **Power Apps App Builder / vibe.powerapps.com on 2026-11-30** (T2 F4, med). Lovable already ships "auto-retire
  abandoned apps", which confirms the pain is real and unsolved by generation (T2 "So what" 5).
- **Price hypothesis:** **one-time migration $2k–$10k + $499/mo platform.** No comparable exists for "migration to a
  governance layer"; the nearest is Saleor's **$18,000 onboarding, rebated over year one** (T4 §1, high) — a useful
  signal that paid onboarding is normal at platform tier.
- **Falsification:** count how many stranded apps actually move. Ask 10 Bubble shops what they are doing in Q1 2027. If
  the answer is "rebuild on Lovable", they are not buying a migration, they are buying a generator.
- **Erased if:** Bubble's acquirer or Microsoft ships a first-party export-to-Copilot-Studio path — which Microsoft has
  already signposted (T2 F4).
- **Evidence:** [T2 F4, F6](T2-funding-outcomes.md) · [T4 §3, §7](T4-commerce-whitelabel.md).

---

### C15 — Marketplace of verified component catalogues
**Grade C · Tier: NO**

- **Buyer:** agencies and vertical vendors wanting pre-vetted components with permission + eval metadata attached.
- **Pain in one sentence:** an agent assembles components nobody has vetted, and there is no signal for which component
  is safe for which role.
- **Wedge:** a catalogue where each component carries role visibility and eval checks.
- **Why us:** catalogue + flat props contract + eval check ids exist
  ([LAYOUT-CATALOGUE-RFC](../../2026-11-16/LAYOUT-CATALOGUE-RFC.md),
  [RFC-EVAL-SERVICE](../../2026-10-24/RFC-EVAL-SERVICE.md)).
- **Price hypothesis:** rev-share — which means no price, and therefore no first-10 path.
- **Falsification:** T5 already ran it: **json-render ships 41 production components free with code export**, and A2UI
  ships six platform renderers free ([T5 F1, F3](T5-genui-standards.md), high). T5's own conclusion: "component
  marketplace as a revenue line" is one of two ideas the research **kills outright**.
- **Erased if:** already erased by free OSS. Do not revisit before a paid, governed catalogue exists somewhere.
- **Evidence:** [T5 F1, F3, "So what"](T5-genui-standards.md).

---

### C16 — Per-visitor layout personalisation and CRO for DTC
**Grade C · Tier: NO (as an entry)**

- **Buyer:** DTC merchant at meaningful traffic/GMV.
- **Pain in one sentence:** "personalisation" everywhere is content-swap inside frozen templates, and testing a new
  layout costs developer days plus an analyst plus a deploy.
- **Wedge:** per-visitor **layout** generation + exact component-level attribution + bandit promotion.
- **Why us:** the mechanism is designed and partly built — layout variants, experiences/audiences, ClickHouse attribution,
  flags ([DIFFERENTIATION-WITH-EXAMPLES](../../2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md) differentiators 1–5;
  [roadmap personalization scope](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md) — audience/experience verified
  locally; **randomised A/B testing is explicitly P3 "not current blockers"**).
- **Price hypothesis:** **$99–$499/mo.** Comparables: Nosto/Dynamic Yield are enterprise-priced (no verified figure);
  Shopify bundles "personalization" as apps at $0–$50; and **we have no lift evidence at all**.
- **Falsification:** ask 5 merchants with >100k sessions/mo what they would pay for a layout-level test with exact
  attribution, then ask what lift they would need. Without a single measured lift number, this cannot be sold — and the
  repo contains no such measurement.
- **Erased if:** Shopify makes section-level personalisation native (it is already app-injected today per the
  differentiation doc's own competitor table), or **agents render the checkout/product surface** (ACP — T5 F4).
- **Evidence:** [T5 F4, "So what"](T5-genui-standards.md) · [roadmap P3](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md) ·
  [DIFFERENTIATION (design/reference only)](../../2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md).

---

### C17 — Sell the release plane to the AI builders themselves (white-label)
**Grade C · Tier: LATER / NO (strategic option, not a motion)**

- **Buyer:** platform or security PM at an AI builder (Lovable-class, Base44-class) that cannot attest customer CI/CD.
- **Pain in one sentence:** their enterprise customers ask for artifact-level proof and the builder has disclaimed the
  only place that proof lives.
- **Wedge:** license the release record + gate as an OEM attestation layer behind their brand.
- **Why us:** the artifact binding is the one thing they structurally refuse to build (it requires the CI/CD and
  production access they disclaim — [lovable.dev/security](https://lovable.dev/security), T6 F4.10).
- **Price hypothesis:** annual licence — no comparable, therefore no falsifiable price.
- **Falsification:** one conversation with a builder's security lead. If the answer is "we will build it", the candidate
  is dead (and it is the likely answer: Lovable already ships approval + audit + AIUC-1).
- **Erased if:** the builder builds it; or the buyer of *us* is the builder (T2 F7: control planes get **bought by the
  runtime** — OpenAI/Statsig, Datadog/LaunchDarkly approach). This candidate is really an **exit hypothesis**, not a
  market entry, and should be filed as such.
- **Evidence:** [T6 F4.10](T6-governance-trust.md) · [T2 F7](T2-funding-outcomes.md).

---

## 3. Scoring

Scale 1–5 on each axis. **Score is not tier** — a high total on a feature-shaped candidate (C13) means "bundle it", not
"sell it". Tier reflects evidence quality, dependency risk, and whether a first-10 path actually exists.

| # | Candidate | Defensibility | Pain urgency | Our right to win | Time to first revenue | Capital efficiency | Total /25 | Evidence grade | Tier |
|---|---|---:|---:|---:|---:|---:|---:|---|---|
| C1 | Agency / multi-client studio per-tenant platform | 4 | 3 | 4 | 4 | 5 | **20** | B | **NOW** |
| C3 | Release record for own-stack operators | 5 | 3 | 4 | 3 | 4 | **19** | B+ | **NOW** (hedge) |
| C4 | White-label client handover for studios | 3 | 3 | 4 | 4 | 5 | **19** | B | **NOW** (inside C1 motion) |
| C2 | Franchisor / brand-portfolio tenants | 4 | 3 | 3 | 2 | 3 | 15 | B− | NEXT |
| C5 | Spec/tenant layer as OEM to SaaS vendors | 4 | 3 | 3 | 2 | 2 | 14 | B− | NEXT |
| C6 | Compliance at SMB price (SSO+audit+billing) | 2 | 3 | 3 | 3 | 4 | 15 | B | LATER |
| C7 | Governance across heterogeneous app fleets | 3 | 4 | 3 | 2 | 2 | 14 | C | LATER |
| C8 | Regulated provable human-in-the-loop | 4 | 4 | 3 | 1 | 2 | 14 | B− | LATER (SOC 2 blocked) |
| C10 | Vertical SaaS kit | 3 | 3 | 2 | 2 | 2 | 12 | C | LATER |
| C11 | Multi-market / localisation delivery | 2 | 3 | 3 | 3 | 4 | 15 | C | LATER |
| C12 | Content-ops CMS replacement | 2 | 3 | 3 | 3 | 3 | 14 | B− | LATER (as wedge) |
| C14 | Orphaned-platform migration | 2 | 4 | 2 | 2 | 2 | 12 | C | LATER (lead-gen only) |
| C17 | Release plane white-labelled to builders | 3 | 2 | 3 | 2 | 3 | 13 | C | LATER / exit hypothesis |
| C9 | Commerce ops for agent-built storefronts | 1 | 3 | 2 | 2 | 2 | 10 | C | **NO** |
| C13 | Agent-as-collab-peer for content teams | 1 | 2 | 4 | 4 | 4 | 15 | C | **NO as entry** (bundle) |
| C15 | Verified component catalogue marketplace | 1 | 2 | 3 | 3 | 3 | 12 | C | **NO** |
| C16 | Per-visitor layout personalisation / CRO | 2 | 3 | 3 | 2 | 2 | 12 | C | **NO as entry** |

**Why the top three are the top three.** C1 has the only competitor set where the gap is documented in three independent
tracks (T1: agency programmes are commercial not operational; T3: governance paywalled at $2,500/mo; T4: no per-tenant
rings after a verification pass). C3 has the **strongest single sentence in the corpus** — the competitor's own FAQ
disclaiming CI/CD and production access — which makes it the hardest for a builder to copy without changing its security
posture. C4 scores as high as C1 partly because it is C1 with a smaller buyer; that is a warning, not a signal: it must
not become a second GTM (T7's "one segment, one motion" rule).

**Why the "later" cluster is large.** Seven candidates are blocked on something concrete: SOC 2 (C8), a billing domain
(C6), builder integrations (C7), importer work (C14), vertical feature depth we do not have (C10), or a channel that does
not exist yet (C11, C12). C17 is not blocked at all — it is an exit hypothesis wearing a candidate's clothes. None of the
seven is blocked on imagination.

---

## 4. Ranked short list (by evidence, not enthusiasm)

1. **C1 — agency per-tenant platform.** SMB agency channel, published channel margin 10–25%, three verified
   comparables for the price, and every primitive already shipped. **The risk is demand, not capability.**
2. **C3 — release record for own-stack operators.** The only claim in the corpus that is quotable *from the competitor's
   documentation* and structurally hard to copy. Narrower buyer, slower cycle, needs SOC 2 eventually.
3. **C4 — handover offer.** Same motion as C1, lower price point, fastest path to a first paying logo; do not market it
   separately.
4. **C2 — franchisor.** Higher ACV, better fit for the permission/release model, but 3–9 month cycles and **no verified
   per-location price anywhere** (T7 A9). Sell only after C1 produces a reference.
5. **C5 — OEM.** T7's "underrated" motion and the only path to an ACV without end-user support, but requires packaging
   (SDK, licence, metering) we have not built.

**The uncomfortable finding:** the two candidates with the best evidence (C1, C3) are both *horizontal infrastructure sold
to operators*, and both depend on a buyer behaviour claim that **no track verified** — that operators will pay for
per-tenant release control rather than accept their builder's tier. T6 Q3/Q4 and T7 Q1/Q2 are the same question asked
four ways, and it costs roughly ten interviews to answer. Until then, this whole longlist ranks a hypothesis.

---

## 5. Where Lovable / Webflow bundling erases a candidate

Bundling is the dominant risk in this corpus, not competition. Stated per candidate, with the specific event and what
survives.

| Candidate | Bundle event that erases it | Who can ship it, how fast | What survives |
|---|---|---|---|
| C1 agency per-tenant | Lovable/Base44 add a **tenant/provisioning API** with per-tenant release pointers; Webflow Team adds per-site approval rings | One sprint for either — Lovable already has workspace roles, publish restriction and CSV audit export (T6 F4.2–F4.4) | Tenant **isolation + offboarding + per-tenant rollback across a fleet**; a builder's workspace model is single-workspace (T6 player table, high) |
| C2 franchisor | Wix Enterprise's existing "Partner Network Websites" gains per-partner release control; Vendasta Vibe exits Beta with persistent per-tenant data | Vibe is **Beta** and persistent storage is **"Coming Soon"** (re-read 2026-11-20) — 2–4 quarters | Corporate→franchisee **role projection** and corporate-level cross-tenant audit |
| C3 own-stack release record | Base44 Compliance API extends to customer artifacts (it cannot without CI/CD access it does not have) — the real threat is **Vanta/Drata moving down-stack** | GRC moving down: 4–8 quarters; builder: cannot without reversing its security posture (T6 F4.10) | The **artifact-digest → checks → approver** binding, which is the whole claim |
| C4 handover | Wix already ships role-based permissions, reversible edits and billing-ownership handoff (T4 §4, high); adding client-visible audit is small | 1–2 quarters | Only tenant-scoped audit — **thinnest moat in the top tier** |
| C5 OEM | Vercel bundles json-render + tenancy; Duda opens API/SSO below Custom | 2–4 quarters | Multi-tenant policy projection; free formats do not include tenancy (T5 F5) |
| C6 compliance at SMB price | **Already partly erased:** Lovable Business at **$50/mo** includes SSO + security centre (T6 F4.4); Softr/Glide need only move SSO down one tier | 1 quarter | Billing pass-through + tenant-scoped audit together — a configuration, not a capability |
| C7 heterogeneous fleet | Base44 Compliance API and equivalents become the default visibility layer | 2–4 quarters | Cross-builder inventory only if builders stay heterogeneous |
| C12 content-ops CMS | Webflow moves publishing workflows below Team ($2,500), or Prismic/Storyblok ship approvals self-serve (Prismic already gives releases **free**) | 1–2 quarters | Release object spanning **page type + app screen** (T3: nobody ships both) |
| C13 agent collab peer | **Already erased twice:** Lovable's separate edit/approve/publish + publish scan at $50/mo; Framer content-editor seat at $10 | shipped | Nothing durable; keep as retention glue |
| C9 commerce ops | **Already erased:** Shopify Spring/Fall '26 bundle prompt-to-store, scheduled rollouts and a change log at $39/mo; ACP gives checkout UI to the agent | shipped | Nothing at merchant level; possibly an OEM module |
| C15 component catalogue | **Already erased:** json-render 41 components free with code export; A2UI six free renderers | shipped | Nothing |
| C16 per-visitor CRO | Shopify native section personalisation, or agent-rendered product surfaces (ACP) | 2–4 quarters | Layout-level control + exact component attribution — but unproven and unpriced |

**The rule that falls out:** a candidate survives bundling only if it needs something the bundler **structurally refuses
to touch**. In this corpus that is exactly one thing: artifacts the builder does not deploy (C3), and the fleet-level
consequences of that (C1/C2). Every other column above is a feature waiting to be a line item in someone else's tier.

---

## 6. What this pass deliberately did not carry

- **"AI app builder for SMBs"** — killed by Base44 at $16/mo with unlimited apps, Durable free, GoDaddy bundling into
  domains (T1 "So what"). Not listed as a candidate.
- **"Native mobile app builder"** — Adalo/FlutterFlow own it with code export (T1). Not listed.
- **"Beautiful marketing sites, AI-made"** — Framer $10, Squarespace ~CA$21 with commerce (T1, T3). Not listed.
- **"Headless CMS with AI writing"** — nine vendors ship it, several free (T3 §5). Not listed.
- **"AI store builder"** — T4 records this as a **killed idea, not a deferred one**. Not listed.
- **"Our proprietary agent-UI protocol"** and **"component marketplace"** — both killed outright by T5. The second is
  retained as C15 **only to show its score**, so the next pass does not re-propose it.
- **"EU AI Act compliance" as a 2026 trigger** — Annex III is 2 Dec 2027, Annex I 2 Aug 2028; Article 50 does not govern
  generated application code (T6 F3). Explicitly not a wedge for C8.

---

## 7. What this pass did not establish (pass-2 assignment)

1. **Whether operators will pay for per-tenant release control at all.** The single question behind C1, C3, C4 and C6,
   and it is unanswered by every track (T6 Q3/Q4, T7 Q1/Q2). Cheapest test: 10 calls with the benchmark sheet from T7
   §F2 in hand. If ≥7 say "separate sites are fine", C1 and C4 should be demoted and C3 becomes the primary.
2. **What a real AI-code procurement questionnaire asks** (T6 Q2). If it asks only org-level questions, C3's artifact
   binding is a feature of whoever sells the org attestation.
3. **What Vibe actually does at depth.** It is the closest direct competitor in our channel. Its own page says Beta,
   no persistent storage, "connect your Supabase" — one demo request as a 20-location agency resolves it.
4. **BigCommerce's per-plan storefront cap** — "max 8" additional or total? One support-chat question changes the
   multi-tenant comparison (T4 open questions).
5. **Whether a tenant can carry a $999/mo charge** or whether that requires a dataset-like isolation story (T7 Q2).
   This is the difference between C1 at $499 and C1 at $999.
6. **COGS per generated+verified tenant page.** Not internal measurement: without it no per-tenant price is defensible
   (T7 Q6). Instrument the eval cost tiers, 2–3 days.
7. **Agency lost-deal evidence.** No agency has been shown to have lost a deal or been breached over AI-built client
   work (T6 Q4). If none has, C1's pain is capacity, not liability — and capacity is a much cheaper sale.

**What would change the ranking fastest:** a single Lovable or Base44 announcement of a provisioning/tenant API.
That one page would demote C1, C2 and C4 simultaneously and promote C3 to primary — which is why C3 is carried as the
hedge rather than a backup.

---

## 8. Evidence index

**Track files (this directory):** [T1](T1-ai-builders.md) · [T2](T2-funding-outcomes.md) · [T3](T3-cms-incumbents.md) ·
[T4](T4-commerce-whitelabel.md) · [T5](T5-genui-standards.md) · [T6](T6-governance-trust.md) · [T7](T7-buyer-pricing-gtm.md)

**Repo capability evidence (all read this pass):**
[`TENANT-PROVISIONING-RFC`](../../2026-11-12/TENANT-PROVISIONING-RFC.md) ·
[`PERMISSION-PROJECTION-RFC`](../../2026-11-16/PERMISSION-PROJECTION-RFC.md) ·
[`GATE-VERDICT`](../../2026-11-12/GATE-VERDICT.md) ·
[`PLATFORM-AUDIT`](../../2026-11-12/PLATFORM-AUDIT.md) ·
[`RELEASE-CONTROL-SUMMARY`](../../2026-11-07/RELEASE-CONTROL-SUMMARY.md) ·
[`RELEASE-VERIFICATION-GAPS`](../../2026-11-07/RELEASE-VERIFICATION-GAPS.md) ·
[`RFC-EVAL-SERVICE`](../../2026-10-24/RFC-EVAL-SERVICE.md) ·
[`LAYOUT-CATALOGUE-RFC`](../../2026-11-16/LAYOUT-CATALOGUE-RFC.md) ·
[`AUTHORITATIVE-ROADMAP-CURRENT`](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md) ·
[`DIFFERENTIATION-WITH-EXAMPLES`](../../2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md) (design/reference, not proof)

**External, dated, as cited by the tracks (not re-fetched by this pass unless marked):**
[lovable.dev/pricing](https://lovable.dev/pricing) · [lovable.dev/security](https://lovable.dev/security) ·
[base44.com/blog](https://base44.com/blog) · [webflow.com/pricing](https://webflow.com/pricing) ·
[shopify.com/editions/fall2026](https://www.shopify.com/editions/fall2026) ·
[agenticcommerce.dev/docs](https://www.agenticcommerce.dev/docs) · [ucp.dev](https://ucp.dev) ·
[json-render.dev](https://json-render.dev) · [sanity.io/pricing](https://www.sanity.io/pricing) ·
[retool.com/pricing](https://retool.com/pricing) · [launchdarkly.com/pricing](https://launchdarkly.com/pricing/) ·
[langfuse.com/pricing](https://langfuse.com/pricing) · [framer.com/pricing](https://www.framer.com/pricing/) ·
[duda.co/pricing](https://www.duda.co/pricing) · [kinsta.com/pricing](https://kinsta.com/pricing/) ·
[prismic.io/pricing](https://prismic.io/pricing) · [storyblok.com/pricing](https://www.storyblok.com/pricing) ·
[upguard.com Supabase exposure](https://www.upguard.com/blog/everything-everywhere-systemic-data-exposure-in-supabase-apps) ·
[veracode GenAI code security](https://www.veracode.com/blog/genai-code-security-report/) ·
[fortune.com Replit database deletion](https://fortune.com/2025/07/23/ai-coding-tool-replit-wiped-database-called-it-a-catastrophic-failure/)

**Re-read by this pass (new primary evidence, 2026-11-20, high confidence for what the pages say):**
[vendasta.com/pricing](https://www.vendasta.com/pricing/) — $99/$499/$999 minimums covering 1–2/3/6 businesses, unlimited
sub-accounts and users, SSO only on Custom, AI Workforce **billed per location**, Custom Enterprise aimed at
"franchise networks, multi-location systems and software companies" ·
[vendasta.com/vibe](https://www.vendasta.com/vibe/) — **Vibe is Beta**; persistent data storage "Coming Soon"; external DB
= "connect your Supabase"; per-client projects each on their own domain with white-labelled output; credits per message
(~150 for copy edits, ~500 for a 4-page site, >1,000 to clone a page).

**Tooling note for the next pass:** `web_search` still returns Firecrawl `429` (retry-after ≈ 23h). `read_page` works via
the local engine but returns the whole page with no focus, and two of the pages I tried are JS-heavy (Yext `/pricing`
404s; Vendasta was readable). Prefer `read_page` on vendor pricing pages and budget context for it.
