# The any-domain thesis — framed, with the evidence for and against

**Date:** 2026-11-21 · **Status:** framing note, not a plan. It exists to settle *what the platform is for* before more
building · **Follows:** [D6/D7](DECISIONS-AND-SCOPE.md) (verification is not the pitch; the buyer starts something) and
[PLATFORM-PLAY.md](PLATFORM-PLAY.md) (sell the time).

---

## 0. The claim, written properly

> Every business will have a site that builds itself and keeps its own record, and the same platform can power any
> domain. So the cost of standing up a business — or a whole new vertical — collapses to days.

Three claims are bundled in that sentence, and they do not have equal evidence. Separating them is the whole job.

| # | Claim | Verdict | What follows |
|---|---|---|---|
| 1 | A site can build itself with AI | **True, and already cheap** | The site is table stakes, not the product |
| 2 | The site can keep *the* record | **True only if it is the business record — and it is not automatically a moat** | The record is retention; the moat is the messy 20% |
| 3 | One platform can power any domain | **Structurally true; commercially it is a partner/module business, not a moat** | Breadth is a production function. You still have to pick |

---

## 1. "The website builds itself" — true, and that is the problem

The interface layer has already collapsed in price. Base44 sells unlimited apps from **$16/mo**; Lovable is **$25/mo**
Pro; Sharetribe's own attempt to vibe-code a marketplace took **60+ hours to a first version and an estimated 100–200
more** before it could take real money, with a checkout that let a $1 booking through ([Sharetribe,
2026-09-18](https://www.sharetribe.com/academy/can-you-vibe-code-a-marketplace/)); Shopify now builds a store by chatting
(Canvas, 2026-10-01). A dev shop quotes **$8k–$20k / 1–2 weeks** for a simple AI-supervised build and **$150k–$300k /
5–9 months** for something real ([Chrono Innovation, 2026-04-29](https://www.chronoinnovation.com/resources/saas-mvp-development/),
vendor page, low confidence).

**Read it correctly:** generation is not where the value is, but it is also not where the *failure* is. The failure is
everything after generation — the data model, permissions, payments, refunds, workflows, records, support. That is the
part a generated codebase does not give you, and the part this platform already is.

**So "everybody gets a website that builds itself" is a true prediction with no business inside it.** The business is in
what the site *is* once it exists.

---

## 2. "It keeps a record" — the only durable half, with a warning label

### Why the record matters

The companies that hold a business's record hold the business. a16z's 2026 framing: *"A system of record that becomes
the identity and permissioning layer … has a structural role that's genuinely hard to displace, not because of the data
it holds, but because of the trust architecture it enforces."* And the switching-cost ladder: *"Replacing your ATS is
painful but survivable. Replacing your CRM is open-heart surgery. Replacing your ERP is open-heart surgery while the
patient is running a marathon"*
([a16z, Seema Amble, 2026-05-13](https://a16z.com/is-software-losing-its-head/)).

That is the strongest argument for your instinct. A site is replaceable; the record of what happened in the business is
not.

### Why the record is not automatically a moat

The same essay concedes the counter-argument: *"AI lowers the cost of recreating the first 80% of a system of record.
The remaining 20%, which are the exceptions, approvals, compliance requirements, and edge-case workflows, is still what
separates a useful wedge from a true replacement"* — and *"in the agentic era"* the interface advantage *"weakens"*.

The market data agrees that "record" is not a magic word:

| Data point | Number | Source |
|---|---|---|
| Toast net revenue retention | **135% (FY2020) → 109% (FY2025)** while ARR grew to $2.5B across 189k locations | [cust.co](https://cust.co/companies/toast/) |
| Toast: software subscription as share of revenue | **16%** — the rest is payments and hardware | same |
| Private SaaS medians, 2026 (n>1,000) | NRR **103%**, GRR **91%** | [SaaS Capital, 2026-04-24](https://www.saas-capital.com/blog-posts/benchmarking-metrics-for-bootstrapped-saas-companies/) |
| Vertical SaaS vs horizontal EV/revenue | **6.9× vs 4.1×** — but the premium sits on *regulated* record-keepers (Samsara 12.8×, Guidewire 10.9×, Veeva 10.1×); Toast trades at **2.6×** | [Windsor Drake, 2026-10-21](https://windsordrake.com/vertical-saas-valuation-report/) |

**What follows:** the record keeps a customer once you have them; it does not win the customer, and it does not by
itself command a premium. The premium is for the **exceptions, approvals, compliance and edge-case workflows** — the 20%
that AI does not regenerate. Which happens to be exactly what this platform's primitives are good at (state machines
with guards, permission projection, an append-only evidence record, gated changes).

**So the pitch is not "we keep a record". It is "we encode the part of your business that AI cannot fake."**

---

## 3. "Any domain" — structurally true, commercially the weakest of the three

### The structure is real

In this repo, a domain is mostly **data, not code**:

- **screens and content** are documents (JSON), materialised per tenant from a catalogue (`packages/layout-defaults`,
  `domains/documents`);
- **workflows** are versioned definitions in the database, with instances pinned to the definition version they started
  on (`domains/machines`, `machine_definition_versions`);
- **permissions** are a capability table projected per session (`@noname/auth`, `domains/auth`);
- **records** are domain-neutral: `evidence_records` keyed by `subject_type` + `correlation_id`, with activities that
  link inputs to outputs (`domains/evidence`);
- **a vertical** is a package of capabilities + machine guards + projections — commerce is the working example
  (`packages/verticals/src/commerce/`: checkout, orders, refunds, inventory).

That is a genuine "domain compiler" skeleton: new verticals reuse the substrate, and only the domain-specific actions
are new code.

### The commercial evidence is less friendly

| Company | What it is | Scale / pricing (2026-11-21) | Mechanism |
|---|---|---|---|
| **Shopify** | Deliberately **not** domain-agnostic — commerce only | $1.6T cumulative GMV, 175+ countries, Q3'26 revenue **+32%**, 22% FCF margin; CA$37–389/mo, take rate 2%→0.2% + cards | Owns **one record** (order/checkout) and a **take rate** |
| **Odoo** | Truly any-domain: one ORM, hundreds of apps, 47 industry pages | **€282M revenue (2023, +33%)**, ~5M users (secondary); ≈CAD 44/user/mo | Shared ledger + **module market + implementation partners** |
| **Salesforce** | Platform + custom objects, industry clouds | $25–$550/user/mo; API is a $25 add-on | Customer record as SOR + **AppExchange** |
| **Frappe/ERPNext** | Free, any-business ERP | $0 software; hosting from **$5/site**; **200+ partners**, "no implementation services directly" | Free core, **partners take the value** |
| **Retool / Airtable** | Builders over *your* data | $10/builder + $5/internal user; Airtable $20–45/editor | Sit **on** a system of record; monetise builders, not the business |

**The pattern is uncomfortable for the thesis:** the domain-agnostic ones monetise per user or per site and outsource the
last mile to partners (Odoo, Frappe); the one that owns a single record and a transaction take rate is an order of
magnitude larger (Shopify). Breadth is real — it is just not where the pricing power is.

**And the trap:** "any domain" is a positioning that makes you nobody's specialist. Every vertical specialist will beat
you on depth inside their vertical, and every AI builder will match you on the first 80% of the interface.

---

## 4. What is actually missing — and it is not a feature

If a vertical costs 9 months today and the platform makes it 2 weeks, then engineering stops being the scarce input.
Three things become scarce instead:

1. **A domain-selection rule.** Which domains have expensive exceptions (the 20%), a record worth keeping, and buyers
   who already have distribution? Without this rule, "any domain" means "no domain".
2. **The 20% encoded per domain.** Each vertical needs its approvals, exceptions and edge cases modelled as machines +
   permissions + records. That is the work, and it is what makes the vertical defensible.
3. **Distribution.** The record keeps customers; it does not find them. Every precedent above solved this with partners
   (Odoo/Frappe), an app market (Shopify/Salesforce), or a channel.

**And in this codebase specifically** — the gap between "keeps a record" as a slogan and as a product:
orders, refunds, inventory and an evidence ledger exist; **customer master data, invoices, ledger/accounting, and the
accounting integrations do not** (no billing domain). For a shop, "the record" is orders + money + tax — we have one of
the three. That is the concrete work behind the sentence "it keeps a record".

---

## 5. The three forks this creates (pick one; they are different companies)

| | **A. One vertical, own the record** | **B. The any-domain substrate** | **C. A vertical studio** |
|---|---|---|---|
| What you sell | A business system for one domain, with the record and (where possible) a take rate | The platform + modules, to builders/partners who serve many domains | Verticals you launch and operate (or sell) yourself |
| Precedent | Shopify, Toast, ServiceTitan | Odoo, Frappe, Salesforce Platform | Constellation/Tiny-style consolidation, venture studios |
| Pricing | $99–$999/mo per business + transaction | Per user/site, partner margin | Revenue from the businesses |
| Scale needed | Thousands of businesses | Hundreds of partners, years | A handful of verticals |
| Fit for 1–3 people | **Good** — narrow, sellable | Poor early — needs a partner economy | **Best for learning**, capital-light |
| Moat | Record + the 20% + brand in the domain | Module breadth + partner lock-in | Speed of launch + operating skill |

**The honest recommendation:** run **C to prove B**. Launch one vertical with a partner who has distribution, timeboxed;
then launch a second; measure the delta. If vertical #2 takes ~5 days against #1's 10, the production function is real and
you can choose between A (own one) and B (sell the factory). If #2 still takes 6 weeks, the thesis is false, you are a
bespoke dev shop, and you should price like one — which is still a business, just not this one.

---

## 6. The proof that settles it (no more analysis)

Two verticals, back to back, both real, both measured:

| | Vertical #1 | Vertical #2 |
|---|---|---|
| Timebox | **10 working days**, hard stop | **10 working days**, hard stop |
| Scope | Site + admin + one workflow with approvals + one paid transaction | Same, different domain, **no new platform code** |
| Pass | A stranger can use it without you narrating | Built in **≤5 days**, reusing #1's package |
| Fail | You touched the platform to make it work | It took ~as long as #1 |

Record four numbers per vertical: **days**, **lines of new code outside the vertical package**, **platform changes
required**, and **what had to be hard-coded**. Those four numbers are the entire evidence base for "any domain" — more
than any market report can give you.

---

## 7. Decisions that are yours, not the analysis's

1. **Do you want to sell software to many businesses (A/B) or run businesses (C)?** Both are legitimate; they need
   different hires, metrics and patience.
2. **What does "record" mean to you** — the business ledger (orders, money, customers, history: buildable, boring,
   sticky) or something else? Attestation is not on this list: it is internal release engineering for our own platform
   releases ([D6](DECISIONS-AND-SCOPE.md)), never a product question.
3. **Which three domains would you bet on** if you had to choose today? The selection rule is: expensive exceptions,
   a record worth keeping, and a buyer who already has distribution.

---

## 8. Evidence index

- **[X1 — any-domain platform precedents](research/X1-any-domain-platform-precedents.md)** — Odoo, Shopify, Salesforce,
  Frappe, Retool, Airtable with pricing and scale; the three mechanisms that separate a platform from a tool.
- **[X2 — record economics](research/X2-record-economics.md)** — Toast retention decay, SaaS Capital medians, vertical vs
  horizontal multiples, the a16z 80/20 argument, AI-builder data-location evidence.
- **[W2 — business-in-a-box market](research/W2-business-in-a-box-market.md)** — Sharetribe's 160–260-hour vibe-code
  result, starter-kit and clone-script prices.
- **[W1 — funding landscape](research/W1-funding-landscape-2026.md)** — 32 headlines, 4 application-layer, zero funded
  booking platforms; the storefront layer being absorbed by AI channels.
- **Code-checked here:** `domains/machines` (versioned definitions), `domains/evidence` (subject/correlation ledger),
  `packages/verticals/src/commerce` (the vertical pattern), `packages/workers/src/resolve-slug.ts` (subdomain-only
  tenancy), no billing/invoice domain.
