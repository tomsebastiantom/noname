# Localization as a market — and the one nobody is actually selling

**Date:** 2026-11-21 · **Question:** is localization a market we can own — and what new market does it open?
**Evidence:** [Y1 tooling](research/Y1-localization-tooling-market.md), [Y2 demand](research/Y2-localization-demand.md)
(prices and pages read 2026-11-21; search discovery was down all day, so the set is what direct fetches reached).

---

## 0. The answer

**"Localization" is a commodity with a €29/mo price point. "Operating the same business in N jurisdictions" is not
sold by anyone, and that is the market.** Every tool on the market localizes **strings**. None of them localizes the
**business**: money, tax, legal text, local payments, per-country admin, local support. That gap is where a platform with
localized content, per-locale routing, per-locale analytics and multi-currency already stands.

And there is a forcing function that is not a growth story: **Quebec Bill 96**. It reaches businesses with no Quebec
office, complaints are anonymous and online, and the regulator is issuing fines.

---

## 1. What the market sells today — and its price ceiling

| Tier | Product | Price (annual, ~5 languages) | What it does |
|---|---|---|---|
| Plugin | WPML, TranslatePress | **€99–€349/yr** | translates a WordPress site |
| SaaS | ConveyThis | **$120–$640/yr** | proxy translation + language switcher |
| SaaS | **Weglot** Pro | **€790/yr** (Business €29/mo = 50k words, 3 languages) | proxy translation, hreflang, glossary |
| TMS | Lokalise / Crowdin / Phrase | **$1,788–$14,940/yr** | developer-oriented translation management |
| Enterprise | Localize, Smartling, Phrase Enterprise | **$25,000/yr floor**, quote above | workflow, QA, integrations |

**Read the ladder:** translation is priced as a *feature* (€99–€790) or a *workflow* ($1.8k–$15k), and the SMB entry point
is **€29/mo**. The language-services industry itself is mature and flat: **$72.6B (2025) → $76.1B (2030), <1% CAGR**, top
100 firms = 19.8% of it ([Nimdzi 100, 2026](https://www.nimdzi.com/nimdzi-100-2026/)). So: no growth tailwind to ride.

**What all of them miss** (from reading their own pricing and feature pages):

1. **Money is never localized.** None touches currency display, price rounding/anchoring, VAT-inclusive vs exclusive
   pricing, or local payment methods (iDEAL, Pix, UPI, Konbini). A flawless German checkout that still charges in EUR and
   only takes cards is the normal outcome.
2. **Legal text is treated as strings.** Nobody generates jurisdiction-correct terms, privacy, imprint or refund text —
   and machine-translating an English ToS into German is a liability, not a feature.
3. **Local support and local content strategy don't exist.** Support is in English (or the vendor's languages); "hreflang
   + translated metadata" is sold as if it were SEO strategy, with no local keyword, competitor or seasonality work.
4. **They assume you already have a site, a CMS and a developer.** The customer must bring the thing being localized.

---

## 2. The forcing function is legal, not aspirational

- **Quebec Bill 96** — the sharpest trigger in North America. **9,125 complaints to the OQLF in 2023–24, +33% year over
  year**, of which **467 targeted out-of-province businesses** (doubled in five years); **CAD 29,500 in fines across 14
  businesses / 18 violations** since January 2023, first offences **CAD 700–30,000**, **eight of them for websites or
  commercial publications** ([Nimdzi, 2025-06-05](https://www.nimdzi.com/quebec-language-regulations/)). It reaches an
  SMB with no Quebec office, no Quebec staff, and an anonymous online complaint channel. Since 2025-06-01, descriptive
  terms in non-French trademarks must also be translated.
- **Canada's Official Languages Act** binds federal institutions (bilingual service, equal prominence) — a hard trigger
  for anyone selling to them.
- **The EU is 27 regimes, not one.** The Consumer Rights Directive explicitly does **not** harmonize the language of
  contracts, so "EU multilingual" is not a single compliance purchase.
- **Demand context** (weaker than vendors claim): "9 in 10 users ignore products not in their native language" (Nimdzi,
  74 countries, 66 languages — **no sample size printed**); **78% of EU internet users bought online in 2025** (Eurostat,
  ~330k respondents). Use these as colour, not as the argument — the argument is Bill 96 and the fines.

---

## 3. What we already have, and the three real gaps

| Localization dimension | In this repo today | Gap |
|---|---|---|
| Content in multiple languages | locale-keyed field maps per document; tenant locale list; per-locale editing and collaboration | — |
| URLs and routing per locale | locale-aware page tree and route resolution at the edge; storefront API takes `?locale` | — |
| Targeting and measurement per locale | locale as an analytics dimension; audiences/experiences bound to locale | — |
| **Money** per market | per-product currency, enabled-currency enforcement, ISO minor units, provider amount/currency matching | **local payment methods** (iDEAL/Pix/UPI), **VAT/tax**, FX/rounding policy |
| Legal text per jurisdiction | nothing | **jurisdiction-correct terms/privacy/imprint** (or a partner) |
| SEO across locales | nothing | **hreflang / localized sitemaps** |
| Support per market | notifications infra only | support hours/languages (a service decision, not code) |

**The honest headline:** we are further ahead on *business* localization (content + routing + money + targeting) than any
translation tool, and behind on *compliance* localization (legal text, tax, hreflang). The second list is smaller, and
part of it is a partner problem, not an engineering one.

---

## 4. The market this opens: one business, N jurisdictions

The factory thesis is "one core, many verticals". Localization adds the second multiplier: **one vertical × N markets**,
where the marginal cost of market #2 is content (AI-assisted, human-checked), a payment method, a legal template and a
locale — not a new codebase.

| Buyer | What they are doing | What they pay for | Why nobody serves them |
|---|---|---|---|
| **Multi-market franchisor / multi-brand operator** | expanding across provinces or countries; each market needs its own site, currency, legal pages, local admin | a per-market deployment of the same business | franchise site platforms are single-language; translation plugins bolt on afterwards |
| **Canadian SMB selling into Quebec** | Bill 96 exposure, anonymous complaints, fines | a French site with correct commercial content, quickly | agencies quote months; plugins translate strings but not commerce or legal text |
| **LSP / localization agency** | has the translation client, no site factory | a white-label "localized site" product they can resell | they sell words, not websites; building a site product is a different company |
| **Non-US vertical operator** | wants a proven US vertical (directory, marketplace, booking) in their own market | the vertical, localized, with local payments | US vendors don't localize; local players build on WordPress |

**The strongest of these for a start:** the **LSP/agency channel** and the **Quebec-exposed Canadian SMB**. One has
clients and no product; the other has a legal deadline and no good option.

---

## 5. Pricing

- **Per market, on top of the vertical:** **+$199–$499/mo per additional country/locale** (content, currency, legal
  template, local payment method). A 5-market operator is $1k–$2.5k/mo — still below a single Kajabi Pro tier, and far
  below an agency rebuild per country.
- **LSP white-label:** **$999–$2,500/mo** for unlimited client sites in their market, they keep the translation revenue.
- **Never sell "localization" as the SKU.** At €29/mo you are competing with Weglot; at "$X per market, live in two
  weeks, with local money and legal pages" you are selling something Weglot structurally cannot do.

---

## 6. The test (two weeks, no new platform code)

Three conversations, one per buyer:

1. **A Canadian brand or franchise selling into Quebec** — ask what they did about Bill 96, what it cost, and whether the
   French site is a translation or a rebuild.
2. **An LSP/localization agency** — ask how many clients ask for "the whole site, not just the words", and what they
   charge for it today.
3. **A multi-country operator** (franchise or multi-brand) — ask what a new country costs them in time and money today.

**Pass bars:** ≥2 describe a rebuild (not a translation) per market; ≥1 has a legal deadline or a client demanding it;
**1 pays** for a market launch at $5,000–$15,000. If all three say "we just use Weglot", the market is real but the buyer
is the LSP, not the SMB.

---

## 7. What would make this wrong

- **Legal text turns into a lawyer per jurisdiction.** If every market needs bespoke terms, the marginal cost stops being
  small and the multiplier disappears. Mitigation: partner with a legal-template provider, or ship "jurisdiction pack"
  templates reviewed once.
- **Local payment methods and tax are deeper than they look.** They are the difference between "localized" and
  "compliant"; price accordingly or partner with a merchant-of-record.
- **The buyer only wants translation.** Then the product is a channel play (sell the factory to LSPs) and the SMB market
  is Weglot's.
- **hreflang is table stakes.** Without it, local SEO is broken; it is cheap to add and should not be presented as a
  feature.

---

## 8. Read next

- [Y1 — localization tooling market](research/Y1-localization-tooling-market.md) — the price ladder and the four gaps.
- [Y2 — localization demand](research/Y2-localization-demand.md) — Bill 96 numbers, the federal act, the EU's 27 regimes.
- [VERTICALS-PLAYBOOK.md](VERTICALS-PLAYBOOK.md) — the vertical × market multiplier and the four numbers to measure.
- [MOAT-AND-EXECUTION.md](MOAT-AND-EXECUTION.md) — why the operating layer, not the feature, is the moat.
