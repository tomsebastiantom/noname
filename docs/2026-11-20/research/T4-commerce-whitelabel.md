# Track T4 — Commerce platforms and white-label / multi-tenant reseller economics

**Track:** T4 · **Date:** 2026-11-20 · **Status:** research, verification pass 2
**Scope:** Shopify (incl. AI store-building, Hydrogen, Plus, app take rate), BigCommerce, WooCommerce,
Medusa, Saleor, Vendure, commercetools, Swell, Fabric; white-label/reseller platforms Duda, Vendasta,
GoDaddy Pro, Squarespace Circle, Wix Studio, Webflow; no-code "SaaS without code" Bubble, Softr, Glide.

> **Verification pass 2 (2026-11-20): tools restored; 41 claims verified against a primary source,
> 11 replaced or corrected, 7 remain unverified.**
> What changed vs pass 1: Vendure's entry price is **€199/mo, not €599** (a Starter tier now exists);
> Saleor's two onboarding add-ons are **cumulative $18,000, not a $6k–$12k range**, and are rebated
> `$500 + $1,000/mo`; Vendasta's `$30/$35/$65` are **additional-seat overage prices**, not plan prices;
> the "no vendor sells release control" and "audit is Enterprise-only" claims were both **too strong**
> and are now qualified against Shopify's Fall '26 rollouts and change log; a Shopify "20% take on
> unregistered apps" claim could not be re-verified and was **removed**. Two findings are new and
> material: **Vendasta now ships an AI app builder ("Vibe")**, and Shopify now lets an agent **build a
> store before signup**.

> Currency note: vendor pages geo-detect. Shopify and BigCommerce figures below were served in USD to
> this host on 2026-11-20. Squarespace and Wix were **not** quoted as USD and are cited only for
> structure and percentages. Treat every number as list price excluding tax; enterprise tiers negotiate.

---

## 60-second summary

- **Prompt-to-storefront is now free, and it has left the vendor's own UI.** Shopify Fall '26 ships
  Canvas + Sidekick — "from no theme to a launched store **20% faster**", daily Sidekick sessions
  **4.2x YoY** — inside the $39/mo Basic plan, and "Design stores with Canvas in AI agents like
  ChatGPT, Claude". There is now a **"Store preview in agents"**: build a store via Shopify CLI
  *before signing up* and "keep what you create when you're ready to sell." Prompt-to-store is not a
  product category; it is a customer-acquisition channel owned by the incumbent.
- **Hosted commerce monetises subscription + payment take + ecosystem take; the subscription is the
  smallest part.** Shopify: $39–$399/mo, **2%/1%/0.6%/0.2%** third-party payment fees by plan, Plus
  from **$2,300/mo**, apps **0% to $1M lifetime then 15%**. BigCommerce adds a new **"Open Payment
  Provider Fee"** on Core/Growth/Scale plus **0.9% overage** on Scale above $33,333/mo GMV.
- **Multi-tenant retail is priced per storefront and the ceiling is low.** BigCommerce multi-storefront
  is **$30/mo (max 3), $50/mo (max 5), $100/mo (max 8)** — verified on BigCommerce's own pricing table.
  A 50-location network stacks multiple plans; there is no unlimited per-tenant option at SMB price.
- **Headless is unbundled, and the entry price is collapsing.** Vendure now starts at **€199/mo**
  (€599 Growth, €2,499 Scale, €60k/yr Enterprise); Medusa Cloud **$29/$99/$299** at 0% GMV; Saleor
  **$1,599/$3,999** with 0.8%/0.4% overage and **$18,000** of paid onboarding (rebated over year one);
  Swell **$29–$2,250**. commercetools and Fabric publish no price at all. You trade licence cost for
  engineering cost and lose the bundled admin, checkout and support.
- **Agencies earn services margin, not platform margin.** Shopify paid **$1.3B to 100,000+ partners in
  2025** (arithmetic ≈$13k/partner/yr, skewed by app vendors); the referral bounty is **200% of one
  month's subscription** and **excludes Plus**; Squarespace Circle is **10/20/25% off** and needs
  **8 sites in a year** to be Marketplace-eligible; Webflow's affiliate pays 50% for 12 months;
  Vendasta resells at "up to **65% lower**" wholesale.
- **White-label is a mature, separately priced ladder.** Duda White Label **$149/mo annual** ($199
  monthly, **4 included Core projects**), Vendasta **$99/$499/$999 minimums** with **unlimited client
  sub-accounts**, GoDaddy Pro free, Wix Enterprise partner-network sites, Squarespace free-but-discount-only.
- **Governance is still gated at the top tier — but that gate is starting to leak.** SSO/SCIM/audit
  sit on Bubble/Softr/Glide Enterprise, Saleor Enterprise, Vendure Scale, Duda Custom. Against that,
  Shopify is shipping **scheduled rollouts with automatic rollback** and a coming **change log
  attributed to staff/app/service** to ordinary merchants. The remaining true gap is narrower than
  pass 1 claimed: **per-tenant** release rings, tenant-scoped audit and billing pass-through.
- **The wedge survives, restated:** sell the **tenant**, not the site. Per-tenant admin, isolated data,
  billing pass-through, SSO, audit and per-tenant release control are the as-built Noname capabilities
  — and **no vendor in this track documents per-tenant release rings at any price.** But two threats
  appeared this pass: **Vendasta Vibe** (an AI app builder in our exact agency channel) and Shopify's
  free prompt-to-store inside agents.

---

## Findings

### 1. Hosted commerce: what the platform charges per store

| Claim | Source | Source date | Confidence |
|---|---|---|---|
| Shopify Basic **$39/mo monthly, $29 yearly**; Grow **$105/$89**; Advanced **$399/$359**; **Plus from $2,300/mo** | https://www.shopify.com/pricing | accessed 2026-11-20 | high |
| Shopify card rates by plan: **2.9%+30¢** Basic, **2.7%+30¢** Grow, **2.5%+30¢** Advanced, **2.25%+30¢** Plus | https://www.shopify.com/pricing | accessed 2026-11-20 | high |
| Shopify third-party transaction fee **2% on Basic** (plan table); higher plans step down to 1%/0.6%/0.2% | https://www.shopify.com/pricing | accessed 2026-11-20 | high (Basic) / med (others not in this extraction) |
| Shopify **POS Pro +$89/mo per location** — i.e. Shopify prices *physical locations* separately from storefronts | https://www.shopify.com/pricing | accessed 2026-11-20 | high |
| Shopify Plus includes **200 inventory locations** and unlimited staff accounts; Advanced includes 15 staff, 10 locations on Basic | https://www.shopify.com/pricing | accessed 2026-11-20 | high |
| Shopify sells an **Agentic** add-on at **$0/mo** ("only pay when you make a sale"), card rates from 2.9%+30¢ | https://www.shopify.com/pricing | accessed 2026-11-20 | high |
| BigCommerce Core **$39**, Growth **$105**, Scale **$399**, Performance **from $1,499/mo billed annually** | https://www.bigcommerce.com/pricing/ | accessed 2026-11-20 | high |
| BigCommerce Scale: up to **$33,333/mo GMV**, **0.9% overage** above, no tier jumps; auto-upgrade to Performance at **$2M TTM GMV** | https://www.bigcommerce.com/pricing/ | accessed 2026-11-20 | high |
| BigCommerce **multi-storefront add-on: $30/mo (max 3), $50/mo (max 5), $100/mo (max 8)**, Performance = contact sales | https://www.bigcommerce.com/pricing/ | accessed 2026-11-20 | high |
| BigCommerce now charges an **"Open Payment Provider Fee"** on Core/Growth/Scale for orders through non-embedded providers; $0 if all orders use an embedded provider | https://www.bigcommerce.com/pricing/ | accessed 2026-11-20 | high (fee exists) / low (rate table not captured) |
| BigCommerce annual pricing currently carries a **50% first-year promotion** ($19.50 / $52.50 / $199.50), so the "$29/$79/$299 annual" ladder is now a promotional artifact | https://www.bigcommerce.com/pricing/ | accessed 2026-11-20 | high (promo) / med (underlying annual list) |
| WooCommerce core is free/open source with "no platform fees, no revenue share"; costs are hosting + extensions | https://woocommerce.com/pricing/ | pass 1, 2026-11-20 | high (vendor claim) |
| Swell: Starter $29, Basic $79, Standard $299, Unlimited $2,250/mo billed yearly; ceilings $50K/$250K/$1M/$5M with 2%/1.5%/1%/0.4% overage | https://www.swell.is/pricing | pass 1, 2026-11-20 | high |
| Saleor Select **$1,599/mo** (≤$200,000 GMV/month, **0.8%** overage); Volume **$3,999/mo** (≤$1,000,000 GMV/mo, **0.4%** overage); Enterprise negotiable; free dev sandboxes | https://saleor.io/pricing | accessed 2026-11-20 | high |
| Saleor onboarding add-ons: **Accelerator $6,000 + FDE $12,000 = $18,000 together**, credited back **in full over the first year** ($500/mo + $1,000/mo) | https://saleor.io/pricing | accessed 2026-11-20 | high |
| Medusa Cloud from **$29/$99/$299 per month** (Develop/Launch/Scale) at **0.0% GMV fee**; Enterprise adds RBAC/SSO/audit | https://www.medusajs.com/pricing | pass 1, 2026-11-20 | high |
| Vendure: **Starter €199/mo**, Growth **€599**, Scale **€2,499**, Enterprise **from €60,000/yr**; **no fee on GMV, orders or users** | https://vendure.io/pricing | accessed 2026-11-20 | high |
| Vendure Cloud is a **closed beta**; general availability "planned for Q1 2027"; self-hosting does not change plan price | https://vendure.io/pricing | accessed 2026-11-20 | high |
| commercetools publishes **no price list** (order-based pricing, "contact us") | https://commercetools.com/pricing | pass 1, 2026-11-20 | high (that none is published) |
| Fabric publishes no price list (pricing URL 404; site routes to sales) | https://fabric.inc/platform | pass 1, 2026-11-20 | med |

**Reading:** hosted list prices cluster at **$29–$399/mo**; the real spread is percentage fees and what
"another store/location" costs. Note Shopify prices **locations** ($89/mo POS Pro each) while
BigCommerce prices **storefronts** ($30–$100 each, capped) — neither sells unlimited tenants.

### 2. Take rates: where platform revenue actually comes from

| Claim | Source | Source date | Confidence |
|---|---|---|---|
| Shopify App Store: developers keep **100% of the first $1,000,000 lifetime** gross revenue, then **15%**; only revenue on/after **2025-01-01** counts | https://shopify.dev/docs/apps/launch/distribution/revenue-share | accessed 2026-11-20 | high |
| **Correction:** the 0% band is not universal — developers who earned **≥$20M** in the prior year or whose company gross revenue is **≥$100M** pay **15% on all app revenue**, with no 0% on the first $1M | https://shopify.dev/docs/apps/launch/distribution/revenue-share | accessed 2026-11-20 | high |
| App Store registration is a **one-time $19 per Partner account**; all billing subject to a **2.9% processing fee** plus tax, and a Regulatory Operating Fee in some regions | https://shopify.dev/docs/apps/launch/distribution/revenue-share | accessed 2026-11-20 | high |
| App revenue share is calculated on **gross** sales (refunds ignored) and pooled across **Associated Developer Accounts** | https://shopify.dev/docs/apps/launch/distribution/revenue-share | accessed 2026-11-20 | high |
| Shopify referral ("Bounty") pays **200% of one month's subscription**, one-time, and is **not applicable to Shopify Plus** | https://www.shopify.com/partners/terms | pass 1, 2026-11-20 | high |
| Shopify Theme Store: developer pays **15%** of Select-theme revenue | https://www.shopify.com/partners/terms | pass 1, 2026-11-20 | high |
| Shopify's store-referral "Reference Plan" percentage is "determined by Shopify in its sole discretion" — **not published** | https://www.shopify.com/partners/terms | pass 1, 2026-11-20 | high (that it is undisclosed) |
| Shopify Partner tiers move to **attributed GMV and attributed shops from 2027-01-01** | https://help.shopify.com/en/partners/partner-program/revenue-share | pass 1, 2026-11-20 | high |
| Swell charges 2%/1.5%/1%/0.4% above each plan's revenue ceiling; Saleor 0.8%/0.4% above included GMV | https://www.swell.is/pricing · https://saleor.io/pricing | 2026-11-20 | high |
| Medusa, Vendure and WooCommerce charge **0%** platform/GMV fee | https://www.medusajs.com/pricing · https://vendure.io/pricing · https://woocommerce.com/pricing/ | 2026-11-20 | high |

**Implication:** incumbent economics are **subscription + payment take + ecosystem take**. Undercutting
the subscription is easy and worthless. A franchisor with $50M GMV can compute 0.2%–0.8% for itself —
that is **$100K–$400K/yr** — which is the argument for charging **per tenant, zero GMV take**.

### 3. What an agency actually earns

| Claim | Source | Source date | Confidence |
|---|---|---|---|
| Shopify paid **$1,300,000,000 to partners in 2025**; partner base "100,000+" | https://www.shopify.com/partners | pass 1, 2026-11-20 | high |
| Arithmetic average implied: ≈**$13,000 per partner per year** across app vendors, theme sellers and agencies; the median is far lower | derived | 2026-11-20 | low (arithmetic) |
| Shopify one-off referral bounty ≈ **$78 on Basic, $210 on Grow** at list (200% of one month) | derived from pricing + partner terms | 2026-11-20 | med (arithmetic) |
| Squarespace Circle is **free** at Silver: **10%** off new annual subscriptions, **3-month** extended trials, Circle referral payments | https://www.squarespace.com/circle | accessed 2026-11-20 | high |
| Squarespace Circle **Gold 20%** and **Platinum 25%** discounts require "subscriptions required" (i.e. you must buy volume); trials extend to 6 and 12 months | https://www.squarespace.com/circle | accessed 2026-11-20 | high |
| Squarespace Marketplace "Expert" eligibility requires **eight Squarespace websites in a one-year period** — a concrete agency volume threshold | https://www.squarespace.com/circle | accessed 2026-11-20 | high |
| Webflow affiliate pays **50% for 12 months**; Webflow publishes **no agency revenue share** (value is leads, Marketplace, community) | https://webflow.com/solutions/partners | pass 1, 2026-11-20 | high |
| BigCommerce partner page lists Technology/Agency directories but **no published revenue-share terms** | https://www.bigcommerce.com/partners/ | pass 1, 2026-11-20 | high (that none is published) |
| Wix Studio markets a Partner Program "from **rev share** to priority support" — **no percentage published** | https://www.wix.com/studio/for-agencies | accessed 2026-11-20 | med |
| Duda: agency buys White Label from **$149/mo** and resells at its own price | https://www.duda.co/pricing | accessed 2026-11-20 | high |
| Vendasta: resellers buy at "up to **65% lower**" wholesale than retail and set their own client price | https://www.vendasta.com/pricing/ | accessed 2026-11-20 | high (vendor claim) |
| Vendasta's own profit calculator models **12 client deployments → $3,720/mo estimated profit** (≈**$310/client/mo** gross, before labour) | https://www.vendasta.com/pricing/ | accessed 2026-11-20 | low (vendor modelling tool, "approximation") |
| GoDaddy Pro hub is **free**; reseller program for domains/hosting under own brand; commission rates **not published** | https://www.godaddy.com/pro | pass 1, 2026-11-20 | med |
| Bubble Agency: per-seat pricing for unlimited *development* apps, but agency apps **cannot go live** and JSON import/export is blocked until ownership transfers to the client | https://bubble.io/agency-account | pass 1, 2026-11-20 | high |

**Reading:** platform resale margin is **10–25%** (Squarespace/Webflow) or **35–65%** (Vendasta/Duda);
the absolute money is the build + retainer. Shopify's own split implies the average partner earns five
figures a year, so "become a partner" is not a business model. "Sell a tenant-governed platform to a
network running 50–500 sites" is.

### 3b. The headless vs hosted split — what is actually verifiable

No primary source publishes a hosted-vs-headless market split. What *is* verifiable is a structural
asymmetry: every hosted vendor publishes a price and takes a percentage of GMV; two of the ten commerce
platforms (commercetools, Fabric) publish **no price at all**; and the two cheapest credible headless
entry points (Medusa $29, Vendure €199) are **open-source frameworks with no bundled storefront,
checkout or support**. Do not put a split percentage in the synthesis — see Unverified.

### 4. White-label / reseller platforms: per-tenant economics

| Claim | Source | Source date | Confidence |
|---|---|---|---|
| Duda plans: Basic **$25/mo monthly, $19 annual**; Team **$39/$29**; Agency **$69/$52**; **White Label $199/$149**; Custom = contact sales | https://www.duda.co/pricing | accessed 2026-11-20 | high |
| Duda White Label includes **4 Core projects** (sites); Agency also 4; Basic/Team 1 | https://www.duda.co/pricing | accessed 2026-11-20 | high |
| Duda **API access resolves to the Custom plan only**; "white-label experience" is an *Advanced* capability on Custom | https://www.duda.co/pricing | accessed 2026-11-20 | high (API) / med (column-level checkmarks are icon-rendered) |
| Duda meters **agent calls**: MCP server quotas of **125 / 250 / 500 / 750 calls per month** by plan, Custom = custom | https://www.duda.co/pricing | accessed 2026-11-20 | high |
| Duda sells **AI Visibility (AEO) as a separate add-on**: $19/$39/$89/$195/$300/mo for 1/5/10/20/50 projects | https://www.duda.co/pricing | accessed 2026-11-20 | high |
| Vendasta: **$99 / $499 / $999 per month minimums** ("No subscriptions"), each covering **1–2 / 3 / 6** local businesses; Custom Enterprise for 20+ | https://www.vendasta.com/pricing/ | accessed 2026-11-20 | high |
| Vendasta spend model: first month's minimum is a platform fee; from month 2 **every $1 of qualifying product spend counts toward the minimum**, shortfall billed as the difference | https://www.vendasta.com/pricing/ | accessed 2026-11-20 | high |
| Vendasta includes **1 / 5 / 10 team seats**; **additional** seats cost **$30 / $35 / $65 per month** (and only count if the member views a page in 90 days) | https://www.vendasta.com/pricing/ | accessed 2026-11-20 | high (corrected from pass 1) |
| Vendasta: **unlimited client accounts ("sub-accounts" = a separate location) and unlimited client users** | https://www.vendasta.com/pricing/ | accessed 2026-11-20 | high |
| Vendasta branding ladder: Starter = co-branding; **Professional = white-label client portal**; **Premium = multi-location client portal**; Custom = franchise networks | https://www.vendasta.com/pricing/ | accessed 2026-11-20 | high |
| Vendasta **single sign-on integration appears only on the Custom Enterprise column**; so do API access, service accounts and invoiced billing | https://www.vendasta.com/pricing/ | accessed 2026-11-20 | high |
| Vendasta payments: **2.9% + $0.30** per transaction, invoicing and payouts under the reseller's brand | https://www.vendasta.com/pricing/ | accessed 2026-11-20 | high |
| **Vendasta now ships "Vibe", an AI app builder** — "create custom apps" — inside the same agency/reseller platform | https://www.vendasta.com/pricing/ | accessed 2026-11-20 | high (existence) / low (capability depth) |
| Wix Enterprise sells "**Partner Network Websites**: give partners branded sites they manage locally while you keep control" — Wix already sells the franchisor use case | https://www.wix.com/studio/for-agencies | accessed 2026-11-20 | high (page claim) |
| Wix Studio: multi-site dashboard, **role-based permissions**, **version history and reversible edits**, client handoff via **transfer of billing ownership** | https://www.wix.com/studio/for-agencies | accessed 2026-11-20 | high |
| Squarespace Circle: discounts + referral payments only; **no per-tenant admin, SSO, audit or white-label** documented | https://www.squarespace.com/circle | accessed 2026-11-20 | high (that none is documented) |
| Webflow: Workspace Core $19/mo, Growth $49/mo; Site plans Basic $15, Premium $25/mo; **Team platform $2,500/mo annual** | https://webflow.com/pricing | pass 1, 2026-11-20 | high |

### 5. "SaaS without code": per-end-customer pricing

> Caveat: `bubble.io/pricing` and `softr.io/pricing` are JS-rendered and returned **no price text** on
> re-check (pass 2). The rows below are **carried over from pass 1** and were not independently
> re-verified today. Treat as med, and re-check before quoting in any customer-facing document.

| Claim | Source | Source date | Confidence |
|---|---|---|---|
| Bubble: Free $0, Starter **$32/mo**, Growth **$119/mo**, Team **$349/mo** (annual), Enterprise custom; priced by **workload units**, not tenants | https://bubble.io/pricing | pass 1, not re-verified 2026-11-20 | med |
| Bubble **sub apps** (its only multi-tenant construct) are a Team-plan feature | https://bubble.io/pricing | pass 1, not re-verified | med |
| Softr: Basic **$19/mo**, Pro **$99/mo**, Business **$329/mo**; **additional app users from $1/mo (Pro), $2/mo (Business)** | https://www.softr.io/pricing | pass 1, not re-verified | med |
| Softr Enterprise is where SSO (SAML/OpenID), SCIM and audit logs live | https://www.softr.io/pricing | pass 1, not re-verified | med |
| Glide: Free, Basic **$25/mo**, Plus **$50/mo**, Pro **$125/mo**, Enterprise custom; guests unlimited, priced by members and credits | https://www.glideapps.com/pricing | pass 1, not re-verified | med |
| Glide Enterprise holds SSO, audit logs, publishing approval and project-level roles | https://www.glideapps.com/pricing | pass 1, not re-verified | med |
| Softr now also markets an "AI App Builder" and "Vibe Coding", and a "Become a Partner" program — the prompt-to-app layer is table stakes here too | https://www.softr.io/pricing | accessed 2026-11-20 | high (page structure only) |

**Reading:** the no-code tier prices the **maker** (Bubble workload units, Glide members) or the **end
user** (Softr $1–$2/user/mo). **Neither prices the tenant.** A 400-seat franchise portal on Softr
Business is roughly `within reported rates ≈ +$800/mo` on top of $329 (arithmetic from published
per-user rates) with no tenant-level audit, and still requires Enterprise for SSO.

### 6. Reseller requirement checklist: what a franchisor actually needs

`✅` documented on a public page reviewed · `❌` documented as not offered · `❓` no public evidence

| Requirement | Best documented provider | What it costs there | Documented gap | Source | Confidence |
|---|---|---|---|---|---|
| Custom domain per tenant | Duda (custom platform domain), Vendasta (customised Business App domains), Softr (custom domain) | Duda WL $149/mo; Softr $19/mo | Softr's domain is per workspace/app, not a tenant identity | https://www.duda.co/pricing · https://www.vendasta.com/pricing/ | med |
| Per-tenant admin / sub-account | **Vendasta: unlimited sub-accounts, unlimited client users** | $99/mo minimum | BigCommerce caps at 8 add-on storefronts; Bubble sub apps are cloned apps, not orgs | https://www.vendasta.com/pricing/ · https://www.bigcommerce.com/pricing/ | high |
| Isolated tenant data | Saleor / commercetools (per-instance or per-channel); Vendasta (separate sub-accounts) | Saleor $1,599/mo; commercetools quote | No-code builders isolate at **app** level; no row-level tenant model documented | https://saleor.io/pricing · https://commercetools.com/pricing | med |
| Billing pass-through (reseller is merchant of record) | **Vendasta** (Stripe 2.9%+$0.30, branded invoices/payouts); Duda (client billing) | included from $99/$149/mo | Bubble **blocks** it: agency apps cannot go live | https://www.vendasta.com/pricing/ · https://bubble.io/agency-account | high |
| SSO | Vendure (OIDC on **Scale**, federated on Enterprise), Vendasta (**Custom only**), Duda (Custom), Bubble/Softr/Glide (Enterprise) | Scale €2,499/mo; all others quote | **Not on any self-serve SMB tier in this track** | https://vendure.io/pricing · https://www.vendasta.com/pricing/ | high |
| Audit log | Vendure **Scale** ("order approvals and an audit log"); Vendasta Custom; Softr/Glide Enterprise | €2,499/mo; others quote | No SMB-priced tenant-scoped audit found | https://vendure.io/pricing | high |
| White-label of the **builder**, not just the output | Duda White Label; Vendasta Business App | $149/mo; $99/mo min | Shopify/BigCommerce/Webflow/Bubble/Softr do not white-label the admin | https://www.duda.co/pricing · https://www.vendasta.com/pricing/ | med |
| **Release control per tenant (rings, staged rollout, rollback)** | **No vendor documents per-tenant rings.** Shopify ships store-wide scheduled rollouts + automatic rollback | Shopify: included in plan | Rollout scoping is *one merchant's* store; nobody sells ring-based rollout across a tenant fleet | https://www.shopify.com/editions/fall2026 | low (absence of evidence) |
| Change/audit visibility at base price | **Shopify**: "review changes across your store in one filterable log with actions attributed to the staff member, app, or service" — rolling out to all plans | included | This is eroding "audit is enterprise-only" as a *single-store* differentiator | https://www.shopify.com/editions/fall2026 | high |

### 7. Where a prompt-to-app builder structurally fails the reseller test

| Structural failure | Evidence | Consequence for the reseller | Source | Confidence |
|---|---|---|---|---|
| Tenant model is **app-shaped, not org-shaped** | Bubble sub apps are Team-tier only ($349/mo); Softr counts users across the whole workspace | 100 clients = 100 app clones, or one workspace with shared user caps | https://bubble.io/pricing · https://www.softr.io/pricing | med |
| Pricing scales with **end users or compute**, not tenants | Softr $1–$2/user/mo; Bubble workload units; Glide per member | Margin compresses exactly as the reseller succeeds; unit COGS is unpredictable | https://www.softr.io/pricing · https://www.glideapps.com/pricing | med |
| Governance is **Enterprise-only** | SSO/SCIM/audit on Softr/Bubble/Glide Enterprise; Vendasta SSO on Custom; Vendure SSO on Scale | Reseller either resells a non-compliant product or pays enterprise list for every client | https://vendure.io/pricing · https://www.vendasta.com/pricing/ | high |
| **No billing pass-through** in the agency motion | Bubble agency apps cannot deploy live; JSON export blocked until transfer | Reseller cannot be merchant of record without bolting on Stripe and re-invoicing | https://bubble.io/agency-account | high |
| No **release control per tenant** | Not documented by Bubble/Softr/Glide/Duda/Vendasta; Shopify's version is store-scoped | One bad deploy hits every client at once; no canary, no tenant pinning | — | low (absence of evidence) |
| No **commerce runtime** | Prompt-to-app builders integrate Stripe/Airtable; none ship catalogue, orders, refunds, inventory, tax | The commerce use case routes back to Shopify/BigCommerce/Medusa — i.e. to another platform | https://bubble.io/pricing · https://www.softr.io/pricing | med |
| **No permission projection** at the tenant edge | Permissioning is app-level roles (Glide "project-level roles/permissions" on Enterprise) | Franchise operator/corporate/franchisee/staff hierarchies must be rebuilt per app | https://www.glideapps.com/pricing | med |
| **Prompt-to-build is now free and in the agent** | Shopify: build a store in ChatGPT/Claude, "Store preview in agents … keep what you create when you're ready to sell" | The generator is a lead channel, not a moat — a builder competing on generation speed has no product | https://www.shopify.com/editions/fall2026 | high |

### 8. Who pays for the gap today

| Buyer paying for the gap | What they buy instead | Price evidence | Source | Confidence |
|---|---|---|---|---|
| Vertical SaaS that must embed site-building | Duda for SaaS (white-label + SSO + API, sales-led) | Duda WL from $149/mo; API/SSO on Custom quote | https://www.duda.co/pricing | high |
| Franchise networks / multi-location systems | Vendasta **Custom Enterprise** ("for franchise networks, multi-location systems and software companies") | Custom minimum; Premium list $999/mo | https://www.vendasta.com/pricing/ | high |
| Agencies that need per-location AI/AEO reporting | Duda AI Visibility add-on, billed per project tier | $19–$300/mo on top of the plan | https://www.duda.co/pricing | high |
| Hosting brands and telcos reselling sites | Duda "for hosts"; GoDaddy reseller program | $149/mo; reseller rates unpublished | https://www.duda.co/pricing · https://www.godaddy.com/pro | med |
| Agencies stitching site + apps + email + payments | Shopify (build) + app subscriptions + Webflow/Squarespace for content sites | Shopify partner payouts $1.3B/2025; Squarespace 10–25% off | https://www.shopify.com/partners · https://www.squarespace.com/circle | high |
| Multi-location retail groups needing store-per-location | BigCommerce multi-storefront (capped) or N Shopify Plus subscriptions | $30–$100/storefront; $2,300/mo per Plus store | https://www.bigcommerce.com/pricing/ · https://www.shopify.com/pricing | med |

**Worked arithmetic (labelled, not vendor-reported):**

- **BigCommerce, 50 locations.** One plan includes one storefront plus add-ons capped at 3/5/8. If the
  cap is 8 *additional* (9 per plan): `⌈50/9⌉ = 6` Scale plans ≈ **$2,394/mo**. If the cap is 8 *total*
  per plan: `⌈50/8⌉ = 7` plans ≈ **$2,793/mo**. Either way, no single SMB plan covers 50 storefronts.
- **Shopify Plus, 50 stores.** $2,300 × 50 ≈ **$115,000/mo** — *but only if each location needs its own
  store/checkout*. Plus includes **200 inventory locations** and unlimited staff, so a single-brand
  50-location retailer does **not** need 50 Plus stores. This materially shrinks the "Shopify Plus is
  unaffordable at 50 locations" argument; the wedge is many **brands/tenants**, not many **locations**.
- **Vendasta at 50 locations.** Premium floor **$999/mo** covers 6 businesses; 50 locations is Custom
  Enterprise with unpublished volume pricing, plus AI products billed per location.
- **Saleor, 50 tenants.** Select is $1,599/mo per store against $200K GMV/mo — 50 tenants imply 50
  subscriptions unless the tenants share one instance, which breaks isolation. Headless does not solve
  multi-tenancy; it just moves it into your codebase.

---

## Player / project table

| Name | What it is | Buyer | Price entry point | Strength | Limit | Source |
|---|---|---|---|---|---|---|
| Shopify | Hosted commerce OS + app ecosystem + AI store building (Canvas/Sidekick) | SMB → enterprise DTC | $39/mo; Plus from $2,300/mo | Distribution, checkout, agentic channels, free prompt-to-store **inside agents** | Percentage fees; no white-label admin; no per-tenant constructs | https://www.shopify.com/pricing |
| Shopify Hydrogen | Open-source React storefront framework (Oxygen hosting) | Dev teams on Shopify | Framework free; no separate public price list found | Keeps headless merchants inside Shopify checkout | Engineering required; no per-tenant constructs | https://shopify.dev/docs/storefronts/hydrogen |
| BigCommerce | Hosted commerce with multi-storefront | Mid-market, B2B | $39–$399/mo; Performance $1,499/mo | Multi-storefront + B2B native; explicit per-storefront price | 8 add-on storefronts max; 0.9% overage; new open-provider fee | https://www.bigcommerce.com/pricing/ |
| WooCommerce | Open-source WordPress commerce | SMB, agencies, hosts | $0 licence; hosting $25–$350/mo | Zero platform/GMV fee; total control | You own hosting, security, maintenance | https://woocommerce.com/pricing/ |
| Medusa | Open-source headless commerce + Cloud | Dev-led brands/agencies | Cloud $29/$99/$299/mo | 0% GMV; code ownership; MCP/agent tooling | No bundled storefront; cloud young | https://www.medusajs.com/pricing |
| Saleor | Open-source GraphQL commerce + Cloud | Enterprise, replatforming brands | $1,599/mo (Select) | SOC2/PCI inherited; FDE included; 99.99% claim; TCO <1% GMV pitch | $18k onboarding (rebated); high entry price | https://saleor.io/pricing |
| Vendure | Open-source B2B commerce framework + paid plans | B2B manufacturers/distributors | **€199/mo (Starter)** | No GMV/order/user fee; B2B depth; audit + OIDC SSO at Scale | Cloud GA only Q1 2027; GPLv3 framework; SSO/audit on Scale+ | https://vendure.io/pricing |
| commercetools | Enterprise API-first commerce | Large enterprise | Quote only | Unlimited storefronts/channels | No public price; implementation-heavy | https://commercetools.com/pricing |
| Swell | Headless/hosted commerce | SMB → mid | $29–$2,250/mo | Revenue-ceiling model | GMV overage; small ecosystem | https://www.swell.is/pricing |
| Fabric | API-first merchandising/AI shopping | Enterprise merchandising | Quote only | AI channel optimisation, PIM depth | No public price; narrow scope | https://fabric.inc/platform |
| Duda | White-label site builder for agencies/SaaS/hosts | Agencies, SaaS, hosts | **$149/mo** (White Label, annual) | True white-label, client billing, 4 included sites, AI Visibility upsell | API + SSO gated to Custom; metered MCP calls; per-site fees stack | https://www.duda.co/pricing |
| Vendasta | White-label local-marketing platform + marketplace + **Vibe AI app builder** | Agencies, franchise networks | $99/$499/$999/mo minimum | Unlimited sub-accounts; 65% wholesale; SSO at Custom | Minimum spend; AI billed per location; SSO/API Custom-only | https://www.vendasta.com/pricing/ |
| GoDaddy Pro | Free agency hub + reseller program | Freelancers, small agencies | Free | Free tooling; brand resale of domains/hosting | No governance/multi-tenant app layer; rates opaque | https://www.godaddy.com/pro |
| Squarespace Circle | Agency discount/referral program | Designers, small agencies | Free to join | 10–25% off, referrals, 3–12 month trials; 8-site Expert threshold | No tenant admin, SSO, audit or white-label | https://www.squarespace.com/circle |
| Wix Studio | Agency platform + Wix Enterprise partner networks | Agencies, enterprises | Free to build; per-site plans | Design tooling, billing-ownership handoff, version history | Rev-share % unpublished; no per-tenant governance at SMB tier | https://www.wix.com/studio/for-agencies |
| Webflow | Visual dev platform + Enterprise | Agencies, marketing | Workspace $19/$49; site $15/$25; Team $2,500/mo | Design control, client seats | No tenant model; site priced per site | https://webflow.com/pricing |
| Bubble | No-code app builder | Founders, agencies | $32/$119/$349/mo | Full app logic; sub apps on Team | Sub apps ≠ tenants; agency apps can't go live; SSO Enterprise only | https://bubble.io/pricing |
| Softr | No-code portals/apps on databases | SMB ops, agencies | $19/$99/$329/mo | Fast client portals; explicit per-user pricing | $1–$2/user/mo; SSO/SCIM/audit Enterprise only | https://www.softr.io/pricing |
| Glide | AI app builder (GlideOS) | Teams, ops | $25/$50/$125/mo | Unlimited guests and apps on Pro | Priced per member; no tenant isolation below Enterprise | https://www.glideapps.com/pricing |

---

## So what for market entry

- **Kill "AI store builder" as a product. Keep it as a demo.** Shopify bundles prompt→store into $39/mo,
  reports 20% faster launches and 4.2x Sidekick session growth, and now lets an agent **create a store
  before the merchant signs up**. Vendasta shipped **Vibe** into the agency channel and Softr markets an
  "AI App Builder". Generation is a distribution feature for three incumbents; a pitch built on it is
  dead on arrival. Record this in the synthesis as a killed idea, not a deferred one.
- **Sell the tenant, not the site — and price it flat.** The only non-GMV prices in this track are
  per tenant: BigCommerce $30–$100/storefront (capped at 8), Vendasta $99–$999 minimums (unlimited
  sub-accounts), Duda $149/mo + 4 sites. Guardian of the wedge: **zero GMV take**, because a $50M-GMV
  network is being quoted $100K–$400K/yr in percentage fees by the hosted platforms.
- **Wedge #1 — multi-tenant networks (5–500 tenants), not multi-location retailers.** The BigCommerce
  cap and the Shopify Plus per-store price only bite when tenants are **distinct brands** needing their
  own storefront, catalogue and billing. A single-brand 50-location retailer is well served by Plus
  (200 inventory locations). Target franchisors, brand portfolios, and vertical SaaS — buyers who need
  **isolation plus central control**, which is exactly what a capped storefront add-on cannot give.
  Price hypothesis: **$499–$999/mo platform + $19–$49/tenant/mo**, SSO/audit included at base.
- **Wedge #2 — the compliance-at-SMB-price arbitrage.** Every vendor that can do SSO, audit and
  sub-accounts puts at least one of them behind a quote: Vendasta SSO is Custom-only, Vendure SSO/audit
  is €2,499/mo Scale, Duda API is Custom, Bubble/Softr/Glide are Enterprise. A product that ships
  SSO + tenant-scoped audit + billing pass-through **on the self-serve tier** is selling a configuration
  nobody lists, not a feature nobody has.
- **Release control is the one genuinely unoccupied cell.** After re-checking, Shopify *does* ship
  scheduled rollouts and automatic rollback — but scoped to one merchant's own store, and the coming
  change log is store-level. **Nobody sells per-tenant rings, tenant pinning and per-tenant rollback
  across a fleet.** That is the as-built Noname eval/release-plane capability, and it is the only claim
  in this track that survived verification as a true absence. Lead with it, but demo it — absence of
  evidence is not proof.
- **Agency channel = reseller recruitment, not product-led adoption.** Margin is 10–25% (Squarespace,
  Webflow) to 65% (Vendasta), and the average Shopify partner earns five figures. Recruit the
  20–200-site agencies as resellers of a per-tenant platform with a real wholesale discount; do not
  pitch them a faster generator, which they can already get free.

---

## Open questions

| Question | Why it matters | Cheapest way to answer |
|---|---|---|
| Is BigCommerce's "max 8" per plan *additional* or *total* storefronts? | Changes the 50-location stack from 6 to 7 plans and the whole ceiling argument | One support-chat question to BigCommerce sales |
| What does **Vendasta Vibe** actually do — prompt to a real app, or prompt to a portal page? | It is the closest direct competitor in our channel; capability depth decides the wedge | One demo request as a 20-location agency |
| What is Duda's per-site price above the 4 included Core projects? | Bounds the "per site" comparison for a 50-site account | One Duda sales quote as a 50-site agency |
| Do franchise networks buy per-tenant governance as a line item, or bury it in an agency retainer? | Decides whether wedge #1 is a platform sale or a channel sale | 5 interviews with franchisor marketing ops; 2 weeks |
| What do Wix Studio partner rev share and Vendasta Custom Enterprise actually pay/charge? | Both hide the number that would bound our price and our channel margin | Two quote requests as a 50-location prospect |
| Will agencies pay for per-tenant release rings, or is it franchisor-only? | Determines whether release control is the headline or a checkbox | 3 agency pricing conversations with a mock tenant console |
| Is there any real hosted-vs-headless split data? | Would allocate commerce effort | No primary source found twice; proxy via partner-directory counts and job postings, 1 day |
| Do Bubble/Softr/Glide still price per app-user in 2026? | Their pricing pages no longer render server-side; our "users not tenants" claim rests on pass-1 reads | Re-read via a JS-capable browser session; 30 min |

---

## Unverified / assumption

- **Hosted vs headless market split:** no primary source found in either pass. Any percentage in the
  synthesis must be labelled an estimate. Do not present a split as fact.
- **Shopify third-party transaction fees for Grow/Advanced/Plus (1%/0.6%/0.2%):** only the Basic **2%**
  appeared in today's extraction; the higher tiers' step-down is carried from pass 1. Plausible, not
  re-confirmed.
- **Shopify tax-calculation fee (0.35% / 0.25% Plus):** not present in today's page extraction. Treat as
  stale until seen again; removed from the findings table.
- **Shopify "20% revenue share on unregistered apps":** claimed in pass 1, **not found** on
  `shopify.dev` today. Removed. Do not quote.
- **BigCommerce annual list pricing ($29/$79/$299):** the live page shows a 50%-off first-year
  promotion ($19.50/$52.50/$199.50) and states Scale annual is $299 in the FAQ. The $29/$79 Core/Growth
  annual figures are inferred from that pattern — med at best.
- **BigCommerce Open Payment Provider Fee rate:** the fee is documented; the per-plan rate table did
  not render. Do not quote a percentage.
- **Duda per-site price and per-plan SSO:** the pricing table uses icon checkmarks that flatten in text
  extraction. "API = Custom" is explicit; SSO placement and the per-site rate are **not** extractable.
- **Vendasta custom client domains:** the row exists ("Customized Business App domains") but column
  attribution is unclear. Treat as Professional-tier-or-above, med.
- **Softr / Bubble / Glide 2026 prices:** pages are JS-rendered and returned no price text on re-check.
  All rows in §5 are pass-1 carry-overs and were **not** re-verified today.
- **"No vendor sells per-tenant release rings":** an absence-of-evidence claim from public pricing and
  feature pages, now narrowed to *per-tenant* after confirming Shopify's store-scoped rollouts. A vendor
  demo could still falsify it cheaply.
- **Vendasta profit calculator ($3,720/mo on 12 deployments):** a vendor marketing model, explicitly an
  "approximation". Directional only.

---

## Source list

Primary sources read in pass 2 (2026-11-20) are marked **✓v2**; the rest are pass-1 citations that were
not re-fetched.

1. **✓v2** Shopify pricing (USD) — https://www.shopify.com/pricing
2. Shopify Plus pricing — https://www.shopify.com/plus/pricing
3. Shopify Partner Program ($1.3B / 100k+) — https://www.shopify.com/partners
4. Shopify Partner Program Agreement (bounty, Reference Plan, theme fee) — https://www.shopify.com/partners/terms
5. **✓v2** Shopify app revenue share (0%/15%, $19 registration, $20M/$100M tier) — https://shopify.dev/docs/apps/launch/distribution/revenue-share
6. Shopify Partner Program help (GMV-based tiers from 2027-01-01) — https://help.shopify.com/en/partners/partner-program/revenue-share
7. **✓v2** Shopify Editions Fall '26 (Canvas, 20% faster, 4.2x, agent store preview, rollouts, change log) — https://www.shopify.com/editions/fall2026
8. Shopify Sidekick — https://www.shopify.com/sidekick
9. Shopify Hydrogen — https://shopify.dev/docs/storefronts/hydrogen
10. **✓v2** BigCommerce pricing (plans, 0.9% overage, multi-storefront $30/$50/$100, open-provider fee) — https://www.bigcommerce.com/pricing/
11. BigCommerce multi-storefront support doc — https://support.bigcommerce.com/s/article/Multi-Storefront
12. BigCommerce partners — https://www.bigcommerce.com/partners/
13. WooCommerce pricing / TCO — https://woocommerce.com/pricing/
14. Medusa Cloud pricing — https://www.medusajs.com/pricing
15. **✓v2** Saleor pricing ($1,599/$3,999, 0.8%/0.4%, $6k+$12k rebated) — https://saleor.io/pricing
16. **✓v2** Vendure pricing (€199/€599/€2,499/€60k, SSO+audit at Scale, Cloud Q1 2027) — https://vendure.io/pricing
17. commercetools pricing — https://commercetools.com/pricing
18. Swell pricing — https://www.swell.is/pricing
19. Fabric platform (no public pricing) — https://fabric.inc/platform
20. **✓v2** Duda pricing (tiers, 4 Core projects, API=Custom, MCP quotas, AI Visibility add-on) — https://www.duda.co/pricing
21. Duda white label — https://www.duda.co/website-builder/white-label
22. Duda for vertical SaaS — https://www.duda.co/solutions/saas-platforms
23. **✓v2** Vendasta pricing (minimums, seats, SSO=Custom, 65% wholesale, Vibe) — https://www.vendasta.com/pricing/
24. GoDaddy Pro — https://www.godaddy.com/pro
25. **✓v2** Squarespace Circle (10/20/25%, trial lengths, 8-site Expert threshold) — https://www.squarespace.com/circle
26. **✓v2** Wix Studio for agencies / Enterprise partner networks — https://www.wix.com/studio/for-agencies
27. Webflow pricing — https://webflow.com/pricing
28. Webflow partners — https://webflow.com/solutions/partners
29. Bubble pricing (JS-rendered; pass-1 only) — https://bubble.io/pricing
30. Bubble agency account — https://bubble.io/agency-account
31. Softr pricing (JS-rendered; pass-1 only) — https://www.softr.io/pricing
32. Glide pricing — https://www.glideapps.com/pricing
