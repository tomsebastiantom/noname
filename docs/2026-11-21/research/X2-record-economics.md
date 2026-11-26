# X2 — Record Economics: retention, build cost, vertical SaaS, and the "record is the moat" claim

Research date: 2026-11-21. **Method note:** `web_search` was down (Firecrawl 429, ~20h retry). All evidence below was
gathered with `read_page` on exact URLs (16 fetches), including HTML DuckDuckGo result pages used only for URL discovery.
Pages are treated as untrusted data. 404/403s are logged in §f.

## 0. Source key (every number below cites one of these)

| ID | Source | URL | Published | Accessed |
|----|--------|-----|-----------|----------|
| S1 | Cust.co company profile — Toast (TOST), NRR history from SEC filings/earnings releases | https://cust.co/companies/toast/ | data thru FY2025-Q4; "last verified 2025-12-31" | 2026-11-21 |
| S2 | Toast FY2025 10-K (primary, linked not fetched) | https://www.sec.gov/Archives/edgar/data/1650164/000165016426000057/tost-20251231.htm | FY2025 (filed 2026) | 2026-11-21 |
| S3 | SaaS Capital, "2026 Benchmarking Metrics for Bootstrapped SaaS Companies" (n>1,000) | https://www.saas-capital.com/blog-posts/benchmarking-metrics-for-bootstrapped-saas-companies/ | 2026-04-24 | 2026-11-21 |
| S4 | a16z, Seema Amble, "Is Software Losing Its Head?" | https://a16z.com/is-software-losing-its-head/ | 2026-05-13 | 2026-11-21 |
| S5 | Windsor Drake, "Vertical SaaS Valuation Report: 2026" | https://windsordrake.com/vertical-saas-valuation-report/ | updated 2026-10-21 (multiples as of 2026-08-21) | 2026-11-21 |
| S6 | Lovable docs, "Connect to Supabase" | https://docs.lovable.dev/integrations/supabase | living doc (mentions May 13 / Jun 22 2026 app cutoffs) | 2026-11-21 |
| S7 | Chrono Innovation, "SaaS MVP Development: From Idea to Product in Days, Not Months" | https://www.chronoinnovation.com/resources/saas-mvp-development/ | 2026-04-29 | 2026-11-21 |
| S8 | Stocks Down Under, "Xero investors think AI is threatening the company…" (FY26) | https://stocksdownunder.com/xero-investors-think-ai-is-threatening/ | FY26 results cycle 2026 | snippet only (403) |

## (a) Retention / NRR / ARPU data points

| Company | Metric | Value | As of | Source |
|---|---|---|---|---|
| Toast | Net revenue retention | **109%** | FY2025-Q4 | S1 |
| Toast | NRR peak / trough | 135% (FY2020-Q4) → 109% (FY2025-Q4), −26pp | FY2020→FY2025 | S1 |
| Toast | NRR trajectory | 135% → 118% (FY2023) → 111% (FY2024-Q1) → 110% (FY2024) → 109% (FY2025) | 2020–2025 | S1 |
| Toast | Locations (customers) | 189,000 | 2026-09-30 | S1 |
| Toast | Total ARR | $2.5B; +24% YoY | 2026-09-30 | S1 |
| Toast | RPO / cRPO | $1.2B total; $1.0B next-12mo | 2026-09-30 / 2026-06-30 | S1 |
| Toast | Subscription revenue mix | **16%** of revenue (rest = fintech/payments/hardware) | 2026-09-30 | S1 |
| Toast | ARPU (**derived**) | $2.5B ARR ÷ 189,000 locations ≈ **$13.2K/location/yr** | 2026-09-30 | S1 (arithmetic mine) |
| Olo | NRR | 114% | latest disclosed | S1 (comparison module) |
| NCR Voyix | NRR | 98% | latest disclosed | S1 (comparison module) |
| Private B2B SaaS (median) | NRR / GRR | **103% / 91%**; 90th pct 117.9% NRR, 100% GRR | 2026 survey, n>1,000 | S3 |
| Private B2B SaaS (bootstrapped, $3–20M ARR) | Growth | median 15% (90th pct 42.3%); prior yr median 20% | 2026 survey | S3 |
| All private SaaS respondents | Growth | median 22% | 2026 survey | S5 citing S3 |
| Xero | Monthly churn | headline **1.14%**, "underlying cohorted" **0.81%** → ≈12.9%/yr and ≈9.3%/yr (**derived**) | FY26 | S8 (snippet, unverified) |
| Vertical SaaS (avg) | NRR | "120%+" vs "110%" horizontal | 2026 | S5 — *low confidence, see §f* |

**Read:** the best-documented system of record (Toast) shows NRR *decaying* from 135% to 109% while ARR still grows 24% —
expansion is compressing, growth is coming from new locations, not from the installed base. Only 16% of Toast revenue is
software subscription; the "record" is a minority of the P&L.

## (b) Build-cost evidence (what a sellable business app costs)

Chrono Innovation's 2026 table (S7, 2026-04-29) — vendor data, treat as an upper-bound quote sheet:

| Approach | Simple SaaS | Moderate SaaS | Complex SaaS |
|---|---|---|---|
| Build yourself | $0 + 2–4 months | $0 + 4–6 months | "not realistic solo" |
| Freelancer | $15K–$40K, 6–10 wks | $30K–$70K, 10–16 wks | $50K–$120K, 4–6 months |
| Agency | $40K–$80K, 8–12 wks | $80K–$150K, 12–20 wks | $150K–$300K+, 5–9 months |
| "Supervised AI build" | $8K–$20K, **1–2 wks** | $20K–$40K, 2–4 wks | $40K–$75K, 3–6 wks |

Definitions given: simple = 1 role, basic CRUD, Stripe billing, 5–10 screens; complex = marketplace, real-time, enterprise SSO (S7).

Two supporting claims from the same page, both useful to the thesis:
- "AI-supervised builds now compress what used to take months and $100K+ into weeks at a fraction of the cost." (S7)
- "A blog with authentication is not a SaaS product. A prototype built in Bolt.new is not a SaaS product." — the gap is
  multi-tenancy, billing, auth, API, data isolation, not screens (S7).
- Billing integration alone = "15–20% of the total development effort" (S7).

**Caveat:** S7 is a dev shop selling exactly the "supervised AI build" line item; its incentive is to make the top rows look
expensive and the bottom row cheap. Directionally consistent with the a16z claim in §d, but no independent dataset.

## (c) Vertical SaaS economics

From S5 (Windsor Drake, 2026-10-21; multiples computed 2026-08-21 from exchange quotes + SEC filings):
- Public vertical SaaS cohort (10 cos) median **6.9x EV/revenue**; horizontal applications **4.1x**; data/infrastructure **9.3x**;
  34-company composite 4.9x.
- Highest multiples are explicitly labelled **"regulated system of record"**: Samsara 12.8x, Guidewire 10.9x, Veeva 10.1x.
  Workflow/ops platforms and payments-weighted names lag: Tyler 6.1x, Blackbaud 2.9x, **BILL 2.4x**.
- Prior reference (2026-08-11, EV/LTM revenue): Toast **2.6x**, nCino 3.8x, Procore 5.6x, ServiceTitan 7.5x.
- M&A: private SaaS median 4.0x EV/TTM revenue in Q2 2026 (SEG); vertical targets were **54% of announced SaaS deals**, up
  from 46% a year earlier; 698 SaaS deals announced in Q2 2026, +9.6% YoY.
- Report's own framing: switching costs "10x higher than horizontal"; "$500,000" switching cost for mid-market; vertical NRR
  "120%+" vs 110%; $85B market growing 25%/yr. **These five claims are unsourced inside the page — see §f.**

Observed tension worth flagging in the thesis: the *multiple premium* attaches to regulated record-keepers (Samsara, Guidewire,
Veeva), not to vertical SaaS as a category — Toast (a genuine restaurant system of record) trades at 2.6x, below the 4.1x
horizontal median.

## (d) "The record is the moat" — strongest arguments, quoted

All from S4 (a16z, 2026-05-13) unless noted.

**1. The record is shared reality, not storage.**
> "A system of record is the authoritative source of truth for a given domain of business data… What makes them powerful
> isn't just that they store data, it's that they become the shared reality an entire organization operates from."

**2. The interface was the moat — and that is exactly what is being repriced.**
> "Which means the UI drove stickiness. It enforced data hygiene. It created shared vocabulary: Leads, Opportunities,
> Accounts… The UI has been the mechanism that kept the data coherent."
> "In the SaaS era, the system of record was defensible because humans lived in the interface. In the agentic era, that
> advantage weakens. The defensible layers shift downward into data models, permissions, workflow logic, and compliance, and
> upward into networks, proprietary data generation, and real-world execution."

**3. Switching cost scales with how much of the business is wired into the record.**
> "Replacing your ATS is painful but survivable. Replacing your CRM is open-heart surgery. Replacing your ERP is
> open-heart surgery while the patient is running a marathon."
> "an ERP sits at the other extreme: the ledger is the audit trail, and your accountants, auditors, and regulators become
> direct stakeholders in any migration."
> "There's no safe moment to cut over, which means that enterprises tend to stick with a provider once they've onboarded."

**4. In an agentic world the record becomes the trust/permission layer — the strongest form of the claim.**
> "A system of record that becomes the identity and permissioning layer for agent-to-agent interactions has a structural role
> that's genuinely hard to displace, not because of the data it holds, but because of the trust architecture it enforces."

**5. Imported data is not the moat; generated data is.**
> "The defensible data is not the data you import; it's the data your product uniquely causes to exist."
> "The best businesses won't just warehouse data entered elsewhere. They will generate new data exhaust through being in the
> loop and include things like observed behavior, response rates, timing patterns, process outcomes, benchmarks, exception
> patterns and agent performance traces."

**6. Salesforce's own repositioning is treated as evidence, with a caveat.**
> "Salesforce announced it would open its APIs and launch a headless product, essentially betting that in an agentic world, its
> value lies in the data layer, not the UI."
> — but: "not much appears to have changed technically: the APIs Salesforce is now marketing as a 'headless product' have largely
> existed for years. In other words it was a classic Salesforce marketing launch."

## (e) AI app builders and records

S6 (Lovable docs, accessed 2026-11-21) is the cleanest primary evidence of where the record actually lives when an AI builds the app:
- "Lovable's built-in backend is enabled by default, so most projects never need a separate Supabase account. It utilizes
  Supabase's open-source foundation" — i.e. the default is *vendor-managed* persistence.
- Backend management, built-in backend vs own Supabase: "The Database, Users, and Storage views inside Lovable" vs "Supabase
  dashboard"; "Infrastructure (backups, instance size, pausing)" → "Managed by Lovable" vs "Managed by you in Supabase."
- **Portability is manual by design:** "Switching between the two is not automatic. Lovable does not move a project from the
  built-in backend to Supabase in one step, or the other way, because it's worth deciding early…"; "There is no automatic
  migration between the built-in backend and your own Supabase project, in either direction."
- **Record integrity is not default:** "Missing RLS policies are the most common way app data gets exposed." Lovable "runs
  automated security checks… and flags issues it finds after schema changes," but the burden is on the builder.
- Schema changes run as reviewed migrations and require approval — the *code* is generated fast, the *record* still needs
  review, approval, and a deploy target.

S7 supplies the complementary line: the AI-built UI is not the product; "multi-tenancy, subscription billing, role-based auth,
API design, and data isolation are baseline requirements" and "Skipping any of these layers means you have a demo, not a product."

Synthesis supported by the evidence: in 2026 the *interface* line item has collapsed (1–2 weeks, $8K–$20K per S7) while the
*record* line items — tenancy, isolation, migrations, permissions, audit, backups — are exactly the ones vendors still manage
for you and refuse to migrate for free (S6). That is the thesis in operational form.

## (f) Unverified / not established

**Fetch failures:** `investors.toasttab.com/news-and-events/press-releases/default.aspx` → 404; `saascapital.com/retention-benchmarks/` → 404;
`cust.co/companies/xero/` → 404; `stocksdownunder.com/xero-...` → 403 (Cloudflare), so Xero churn rests on a search snippet.

**Numbers I could not verify:**
- S5's "10x switching costs", "$500,000 mid-market switching cost", "vertical NRR 120%+ vs 110% horizontal", "$85B market
  growing 25%/yr", "penetration below 15%" — no sample, no citation, no period inside the page. Do not cite these as data.
  The same page's *multiples* (6.9x vs 4.1x) are attributed and computed, and are the usable part.
- Xero churn 1.14% / 0.81% (S8) — snippet only; confirm against Xero's FY26 results presentation before publishing. Also
  ambiguous whether these are monthly or annualized; my annualization is arithmetic, not Xero's own figure.
- Toast ARPU — Toast does not disclose ARPU in the material fetched; $13.2K is my division of ARR by locations.

**Single-source claims (snippet only, page not fetched):**
- lovable.dev/supabase-integration: "Without it, Lovable can still build your UI, but you'd have nowhere to persist data or
  manage users out-of-the-box." — the single best one-line quote for the thesis, but I only have the search snippet.
- totalum.app, "Lovable Security Study (November 2026)": "7,403 of 24,664 Supabase-backed Lovable sites had readable email
  tables." High-value if true; needs the primary page and methodology before use.
- a16z.news, "From 'System of Record' to 'System of Intelligence'" — exists per search results; not fetched, not quoted here.
- rapidevelopers.com: Lovable Cloud data "is not visible in your own Supabase dashboard" — secondary blog, not fetched.

**Gaps that remain (thesis risk):**
- **No Shopify, Lightspeed, or Intuit retention/NRR/ARPU data.** Toast is the only fully-sourced system of record in the table.
  Intuit's QBO retention and Shopify's Plus NRR are the two most load-bearing missing numbers.
- **No independent build-cost dataset.** Item (b) rests on one vendor's pricing page; no accelerator, a16z/Sequoia, or survey
  data with engineer-months was obtained.
- **No Base44, Retool, or Bubble data-limit documentation** — item (e) rests on Lovable + one dev-shop essay.
- **No direct evidence that AI-built apps churn faster or lose their records.** The mechanism is documented (S6: no automatic
  migration, RLS exposure is the top breach vector); the outcome is not measured anywhere I fetched.
- **Counter-evidence left standing:** S4 explicitly says AI "lowers the cost of recreating the first 80% of a system of record,"
  and that Toast's own NRR fell 26pp in five years. Any claim that records are *automatically* durable is unsupported by
  everything above.
