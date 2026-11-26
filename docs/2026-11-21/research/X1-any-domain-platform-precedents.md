# X1 — Did "one platform, any business domain" ever work as a business?

Collected 2026-11-21 by local fetch (Firecrawl search was rate-limited; all URLs below were fetched
directly and are the source for every number). Prices are the vendor's own list prices on that date,
in the currency the page served (Odoo CAD, Shopify CAD, Salesforce USD). "Secondary" marks figures
taken from a Wikipedia summary of press reporting rather than the vendor.

## (a) Comparison table

| Company | Domain-agnostic part | Domain-specific part | Pricing (2026-11-21) | Scale | Why it became a platform |
|---|---|---|---|---|---|
| **Odoo** | One ORM + one database; 100s of apps on one per-user fee; Studio/API for custom models | Nothing in the product; 47 industry landing pages and partner-delivered implementation carry the vertical part | One App Free (1 app, unlimited users); Standard ≈CAD 44/user/mo billed yearly (CAD 55 monthly); Custom ≈CAD 73.90 (CAD 92) incl. Studio + External API; Light User CAD 12.90 | Secondary: €282M revenue 2023 (+33%), >2,200 staff, 5M+ users (2021), $5.26B valuation (Nov 2024) | Shared record system (accounting/inventory/sales in one DB) + module marketplace + partner network; every app writes to the same ledger |
| **Shopify** | Store/order/customer spine, checkout, payments, admin, app APIs | Commerce only — no accounting, no HR, no manufacturing | Basic CA$37/mo yearly (49 monthly), Grow 99 (132), Advanced 389 (517), Plus from CA$3,400/mo; third-party payment fee 2% / 1% / 0.6% / 0.2%; card 2.8%→2.15% + 30¢; tax calc 0.25% (0.15% Plus) | Millions of merchants, 175+ countries; $1.6T cumulative GMV; >14% US e-commerce share; Q3 2026 revenue +32%, FCF margin 22% | Take rate on the transaction + order record of truth + App Store; checkout is the choke point money must pass through |
| **Salesforce** | Lightning platform: custom objects, Flow, App Builder, AppExchange | Sales/Service/Marketing/Commerce clouds; industry clouds sold separately | Free Suite $0; Starter $25; Pro Suite $100; Core $195; Advanced $395; Max $550 per user/mo; API +$25/user/mo on Starter; Agentforce from $125; Revenue Cloud from $200 | 150,000+ businesses (vendor claim) | Customer record as system of record + metadata/custom-object layer + AppExchange/AgentExchange partner economy; you cannot leave without losing the record |
| **ERPNext / Frappe** | GPL-3.0 ERP framework (DocTypes, no-code builder) for any business | None shipped; 10 industry pages + 200+ certified partners do implementation | Software $0; hosting $5/mo site, $20/mo server, $125/mo dedicated; "not per user" | 200+ implementation partners; company revenue = hosting + enterprise support only | Partner network replaces the vendor's sales force — and captures most of the value |
| **Retool** | App/workflow builder over the customer's own DBs and APIs | Nothing; customer supplies schema, data, business logic | Free (5 users); Team $10/builder + $5/internal user per mo (annual); Business $50 + $15; Enterprise custom (self-hosted/air-gapped, SSO/SCIM/audit logs) | 10,000+ teams (vendor claim) | Sits on top of an existing system of record instead of being one; monetises builders, not business users |
| **Airtable** | Relational base + interfaces + automations, any workflow | Nothing; customer supplies the domain model | Team $20/user/mo annual; Business $45; Enterprise Scale custom; charged per editor only; 100M-record ceiling on Scale | Not disclosed on page | Cheap record store that spreads bottom-up, then upsells governance (SSO, audit, scale) |
| **Bubble** | Visual app builder, any app | Nothing | Page is JS-rendered — no price retrieved | — | Unverified (see below) |
| **Zoho / HubSpot** | Suite-of-apps (Zoho) and hub-of-apps (HubSpot) | CRM/sales/marketing primitives | Pages 404 or JS-rendered — no numbers retrieved | — | Unverified (see below) |

## (b) The mechanism that separates a platform from a tool

Three things recur in every company above that reached scale, and are absent in the ones that did not.

**1. It owns a record that other software must read or write.** Odoo's entire pitch is that all apps
share one database and one per-user fee ("The Standard and Custom plans include all apps for a single
fee", odoo.com/pricing, 2026-11-21). Salesforce sells the customer record and lets you add custom
objects to it; Shopify owns the order and the checkout. Retool and Airtable explicitly do *not* own it —
Retool's own copy says apps are "connected to your own data" (retool.com/pricing, 2026-11-21), and
Airtable charges per editor on a base the customer designs. That is the whole difference: a tool is
swappable, a system of record is not.

**2. It monetises a transaction or a seat tied to the record, not the configuration work.**
Shopify takes 2% of third-party-processed sales on Basic and 0.2% on Plus, plus 2.8%→2.15% card rates
(shopify.com/pricing, 2026-11-21) — revenue scales with merchant GMV, not with how much the merchant
configured. Salesforce's ladder is $25 → $550/user/month with API access as a $25 add-on on the entry
tier (salesforce.com/sales/pricing/, 2026-11-21). Odoo charges *per paying user* and defines exactly who
counts ("a paying user is someone who has access to the Odoo backend... External users... are not paying
users", odoo.com/pricing). Contrast Frappe: hosting from $5/month per site with no per-user fee
(erpnext.com/pricing → frappe.io/erpnext/pricing, 2026-11-21). Free + horizontal + no take rate = the
vendor captures hosting margin while partners capture the customer.

**3. It outsources the last mile to a certified partner economy, and the partner economy is the moat.**
Frappe states it plainly: "Frappe does not provide any implementation services directly. Instead, we
work with a global network of 200+ certified partners" (frappe.io/erpnext/pricing, 2026-11-21). Odoo
routes companies >50 employees to partners and >250 employees to itself (odoo.com/pricing). Salesforce
sells "Access to AgentExchange" from the $100 tier and pushes integrations to MuleSoft licenses
(salesforce.com/pricing/, 2026-11-21). Shopify's nav advertises the "Shopify App Store — largest
commerce ecosystem". The domain-agnostic core is only sellable because someone else does the vertical
configuration; the platform's job is to make that work cheap and to keep the record.

A fourth, weaker pattern: **compliance is bundled, not left to the customer.** Shopify advertises PCI
Level 1 certification, tax calculation, and "checkout that converts 15% better on average"
(shopify.com/pricing, 2026-11-21); Odoo bundles hosting, backups, 24/5 support and upgrades into every
plan. Nobody buys a blank canvas for payroll tax or card data.

## (c) Failure evidence — what happens to "configure it for any industry"

**(c1) The horizontal product cannot deliver itself; the partner does, and takes the margin.**
Frappe's model is the cleanest documented case: software is $0 and GPL-3.0, hosting starts at $5/month,
and implementation is explicitly not the vendor's business (frappe.io/erpnext/pricing, 2026-11-21). The
result is a genuinely domain-agnostic ERP with a 200+ partner network — and a revenue model that is
hosting plus support, not a platform take rate. Compare Shopify, which charges CA$37/month *and* up to
2% of GMV: the platform that owns the transaction compounds, the one that ships a configurable
framework rents out servers.

**(c2) Even the most domain-agnostic vendor buys vertical go-to-market.** Odoo's pricing page carries 47
industry landing pages (Book Store, Brewery, HVAC, Law firm, Solar, Pharmacy, …) and splits
implementation by company size (odoo.com/pricing, 2026-11-21). ERPNext does the same with 10 industry
pages. If "any business" were self-serve, these pages would not exist; the vendor substitutes pre-built
vertical messaging for the configuration the customer cannot do alone.

**(c3) Builders that stay horizontal stay small and stay adjacent.** Retool: 10,000+ teams after roughly
a decade, priced per builder at $10–$50/month, still describing itself as replacing "the internal tools
they'd otherwise wait months for engineering to build" (retool.com/pricing, 2026-11-21). Airtable:
per-editor pricing, 100M-record ceiling, sold as a base you fill yourself. Both are real businesses, but
neither became a system of record — the customer's ERP/database remains the record and either product
can be lifted out. That is the "generic tool" equilibrium: useful, defensible only at the department
level, priced per seat of the *builder*, not per unit of business value.

**(c4) Hard limit as a churn trigger.** Airtable stops writes at plan record limits ("you will not be able
to add more records or attachments until you upgrade", airtable.com/pricing, 2026-11-21); Retool puts
self-hosting, SSO/SCIM and audit logs behind Enterprise (retool.com/pricing). Customers who need those
are exactly the ones who have outgrown a tool.

No primary source retrievable today documents a named company dying *because* it tried to be
domain-agnostic; the closest documented artefact is the partner dependency in (c1). Candidates I could
not verify are listed in (d).

## (d) Unverified

- **Bubble**: bubble.io/pricing returned a JS shell with no prices ("Very little text came back"). Its
  plan tiers, workload-unit metering and any scale figures are unverified. No page fetched.
- **Zoho**: zoho.com/pricing.html returned 404; the working path was not found within the fetch budget.
  Suite breadth ("Zoho One") and price are unverified.
- **HubSpot**: hubspot.com/pricing/crm returned a JS shell (titled "Free Tools"). Seat prices and hub
  bundling unverified.
- **Odoo scale figures** (€282M 2023 revenue, 2,200 staff, 5M users, $5.26B valuation) come from
  en.wikipedia.org/wiki/Odoo (last edited 2026-11-12), citing De Tijd/CNBC/TechCrunch — secondary, not
  the company's own filing. odoo.com/about-us returned 404.
- **Odoo price precision**: the pricing page toggles monthly/yearly and renders struck-through values;
  CAD 44 vs 55 and 73.90 vs 91.90 were read from that toggle. Treat as approximate list price.
- **Shopify "$1.1 trillion" vs "$1.6T cumulative GMV"**: the pricing page says $1.1T, the investor page
  says $1.6T cumulative since inception (shopify.com/pricing; shopify.com/investors, 2026-11-21). Likely
  different cut-off dates; both cited as served, neither reconciled.
- **Google App Maker** (a "build any internal app" tool) was my intended documented shutdown case;
  the guessed Workspace Updates URL 404'd. Not used as evidence.
- **Salesforce "150,000+ businesses"** is a marketing claim on salesforce.com/pricing, not an audited
  customer count.
- **Retool "10,000+ teams"** and **Shopify "checkout converts 15% better"** are vendor claims.

## So what (for the parent question)

Domain-agnostic works when the platform owns the record and taxes the transaction; it degrades to a tool
when the customer keeps the record and the vendor charges per seat. The strongest counter-example is
Shopify: a deliberately *non*-agnostic platform (commerce only) that reached $1.6T cumulative GMV,
millions of merchants and +32% revenue growth (Q3 2026) by owning one record and one take rate — while
the fully general suites (Odoo, Frappe) depend on partner networks and, in Frappe's case, monetise
hosting at $5/month. Breadth is not the moat; the ledger is.
