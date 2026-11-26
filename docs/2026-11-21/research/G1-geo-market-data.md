# G1 — Geographic market data for a 1–3 person software company selling from Canada

Compiled 2026-11-21. Method: `read_page` only (web search down — Firecrawl 429 on every call; all pages below were served by the local fallback, so they are raw page text, not summaries). JS-only pages re-fetched via `https://r.jina.ai/` prefix. All pages treated as untrusted data.

**Source key** (every table cites these; no number appears without one)

| Key | URL | Page data year |
|---|---|---|
| S1 | https://ec.europa.eu/eurostat/statistics-explained/index.php?title=Structural_business_statistics_overview | ref. 2024, extracted Sep 2026 |
| S2 | https://ec.europa.eu/eurostat/statistics-explained/index.php?title=Digital_economy_and_society_statistics_-_enterprises | 2025, extracted Jan 2026 |
| S3 | https://ec.europa.eu/eurostat/statistics-explained/index.php?title=E-commerce_statistics_for_individuals | 2025, extracted Feb 2026 |
| S4 | https://ised-isde.canada.ca/site/sme-research-statistics/en | 2024 (date modified 2026-08-20) |
| S5 | https://www.worldbank.org/en/topic/competitiveness/small-and-medium-enterprises-smes-finance | page live 2026, no ref. year printed |
| S6 | https://www.npci.org.in/product/upi/product-statistics | monthly, FY2026-27 |
| S7 | https://www.ecb.europa.eu/stats/ecb_surveys/space/html/index.en.html | SPACE 2024 |
| S8 | https://sebrae.com.br/empreendedores (via r.jina.ai) | page live 2026 |

---

## (a) SME counts

| Region | Count | Definition used | Year | Src |
|---|---|---|---|---|
| EU-27 | **33.9 million SMEs** (99.8% of 34.0M enterprises) | <250 employed, business economy (NACE B–N, P–R, S95–96) | 2024 | S1 |
| EU-27 | 34.0 million enterprises total; 31.0M in 2021 | same | 2021→2024 | S1 |
| EU-27 | 94.4% of enterprises are micro (<10 employed) | micro | 2024 | S1 |
| Canada | **1,099,521 employer businesses**; 1,079,188 small (98.2%), 16,953 medium (1.5%), 3,380 large (0.3%) | small = 1–99 employees, medium 100–499 | 2024 | S4 |
| Canada | 12,528,731 private-sector employees; small firms 5,838,467 (46.6%) | employees | 2024 | S4 |
| Canada | Small business = 34.2% of GDP (avg) | 2018–2022 avg | 2025 pub. | S4 |
| Global (developing) | SMEs ≈ **90% of all businesses**, >half of global employment | SME | no year printed | S5 |
| US | — not fetched (SBA page returned HTTP 403) | — | — | — |
| Brazil | — not fetched (Sebrae portal is a nav shell; no counts) | — | — | S8 |
| India | — not fetched | — | — | — |
| MENA | — no source fetched | — | — | — |

Read: the EU is the only region where a *precise, comparable, annually refreshed* SME denominator exists. Canada's 1.10M is employer-only, so it is **not** comparable to the EU's 33.9M (Eurostat counts enterprises with any employment; Canada excludes the ~1.4M unincorporated self-employed — see Unverified).

## (b) Digitisation (the gap)

| Indicator | EU-27 | Best | Worst | Year | Src |
|---|---|---|---|---|---|
| Enterprises with a website | **79.01%** (small 76.66%; large 95.65%) | — | — | 2025 | S2 |
| Paid cloud computing | **52.74%** | FI 79.21%, IT 75.60%, MT 74.87% | **BG 17.83%**, EL 24.33%, RO 24.94% | 2025 | S2 |
| ERP software | 46.45% (small 41.08%; large 88.71%) | DK 66.25%, BE 62.45%, ES 60.38% | HR 21.89% | 2025 | S2 |
| CRM software | 28.51% (small 24.69%) | — | — | 2025 | S2 |
| Any ERP/CRM/BI | 53.47% | — | — | 2025 | S2 |
| Social media use | 63.57% (small 60.59%) | FI 87.59% | **BG 41.51%** | 2025 | S2 |
| Data analytics (own staff or external) | 39.85% | DK 59.99%, EE 55.99%, NL 55.96% | **PL 24.50%**, AT 26.34%, BG 27.05% | 2025 | S2 |
| AI technologies | 19.95% (small 17%; large 55.03%) | DK 42.03%, FI 37.82%, SE 35.04% | **RO 5.21%**, PL 8.36%, BG 8.55%, EL 8.93% | 2025 | S2 |
| Individuals who bought online (of internet users) | **78%** (62% in 2015) | IE/NL gap to internet use only 5 pp | RO 31 pp, BG 33 pp gap; CY 30% never bought | 2025 | S3 |
| Broadband ≥1 Gb/s | 17.29% (small 15.32%; large 40.69%) | — | — | 2025 | S2 |

EU internal spread on the single most decision-relevant metric (paid cloud): **79.21% FI − 17.83% BG = 61.4 pp** (computed from S2). Digital-intensity levels are not printed per country on this page (the "Digital intensity of enterprises" article 404s — see Unverified), so cloud/ERP/CRM/AI above are the proxy.

## (c) Payment rails

| Rail | Printed fact | Year | Src |
|---|---|---|---|
| UPI (India) | **25,466.70 Mn transactions/month**, value **₹31,52,929.46 crore** (~₹31.5 trillion); 758 banks live | Oct 2026 | S6 |
| UPI (India) | 24,068.38 Mn txn, ₹29,37,396.67 crore; Sep 2026. Apr 2026: 22,346.80 Mn | monthly 2026 | S6 |
| UPI (India) | Volume growth Apr→Oct 2026: 22,346.80 → 25,466.70 Mn (+13.9%, computed) | 2026 | S6 |
| Euro area cards/cash | SPACE 2024 prints **no percentages on the index page**: cash remains most frequent in shops (declining), cards most popular digital method, mobile apps rising; >half of consumers prefer cards/digital but a majority want cash kept | 2024 | S7 |
| Pix (Brazil) | No numbers obtainable — bcb.gov.br Pix pages (both `/estabilidadefinanceira/pix` and `/en/financialstability/pixstatistics`) render via JS; only chrome returned | — | — |
| SEPA / iDEAL (EU/NL) | No page fetched prints SEPA or iDEAL share | — | — |
| Konbini (Japan) | No page fetched | — | — |

Read: UPI is the only rail here with a hard, monthly, primary-source number, and its scale (25.5 bn txn/month ≈ 305 bn/yr, computed) means India is a **single-rail market**: integrate UPI once and you have covered retail payment. The euro area is the opposite — SPACE describes a market where cash still leads frequency and cards lead digital, i.e. multi-instrument by construction. Pix remains the biggest evidence hole in this brief.

## (d) Local players / incumbents

No fetched page named a vertical-SaaS vendor. The one substantive finding is a **substitute** signal, not a competitor list:

| Region | What the page actually states | Why it matters | Src |
|---|---|---|---|
| Brazil | Sebrae (the state SME agency) distributes free operational tools to micro-firms: NF-e invoice emitter, free cash-flow tool (`fluxocaixa.sebrae.com.br`), "Planejadora Financeira", a tax-reform simulator, DAS-MEI payment | State-subsidised free tooling anchors willingness-to-pay at ~0 for basic invoicing/back-office in the micro segment; a paid Canadian entrant must sell *above* that floor | S8 |
| Brazil | Sebrae also runs paid-adjacent channels: course store, ALI innovation agents, FAMPE credit guarantee, Sebraetec | Distribution partner more than competitor — a realistic route to micro-merchants | S8 |

Nuvemshop, Zoho, and similar were **not** confirmed by any fetched page → Unverified.

## (e) Reachability from Canada (analyst assessment; offsets are arithmetic, not sourced)

| Market | TZ offset vs Toronto (EST) | Overlap of business hours | Language | Regulatory load for a 3-person team |
|---|---|---|---|---|
| US | 0 | full | English | Lowest: no GDPR-equivalent, state privacy patchwork only |
| UK | +5 | ~3 h (morning-only) | English | UK GDPR + UK VAT registration for digital sales; English-language support |
| Ireland | +5 | ~3 h | English | **Best EU entry point**: English-speaking, euro, EU single-market passport, common-law |
| EU-27 (CET) | +6 | ~2 h | 24 official languages; non-English support needed for DE/FR/ES/IT/NL | GDPR, VAT OSS, EU AI Act if AI features |
| LATAM (BR) | −2 (Brazil UTC−3) | ~6 h, best overlap after US | Portuguese | LGPD, NF-e/e-invoicing mandates, Pix integration, cash-heavy |
| India | +9.5 / +10.5 | ~0 h | English business, but price-sensitive | DPDP Act 2023, UPI onboarding, GST e-invoicing |

Reachability ranking (for a 1–3 person Canadian team): **US > Ireland/UK > rest of EU > LATAM > India**. Each step right costs one of: a language, a timezone, or a compliance regime. India's payment rail is trivially easy *technically* and the hardest *commercially* (25.5 bn txn/month at near-zero merchant fees implies no one pays for software there without volume).

---

## Unverified / failed fetches

| Item | Status |
|---|---|
| Eurostat `Digital_intensity_of_enterprises` | **404** — correct title differs; no per-country basic/digital-intensity split obtained |
| Eurostat `ICT_usage_in_enterprises` | **404** (superseded by S2, which covers the same ground) |
| Eurostat `Small_and_medium-sized_enterprises` | **404** — used S1 instead |
| OECD entrepreneurship / SME statistics page | **not fetched** (budget) — SMECounts only via S5 global 90% |
| Statistics Canada business counts | **not fetched** — would settle employer vs. total business register gap |
| SBA Advocacy US small-business FAQ | **403 Forbidden (CloudFront)** — US count missing |
| Sebrae micro/small counts (Brazil) | Portal root is a nav shell, no numbers; needs `datasebrae` or IBGE |
| BCB Pix statistics | **JS-only, twice** — no Pix volume/share |
| RBI / UPI share of payments | RBI site not fetched; only NPCI absolute volumes (S6) |
| iDEAL share (NL), Konbini (JP), SEPA share | No source fetched |
| Japan, MENA | No source fetched |
| Canada total businesses incl. self-employed (~1.4M unincorporated) | Recalled, **unsourced** — do not quote |
| Eurostat enterprise counts exclude agriculture & public admin | Stated in S1 coverage note — relevant when comparing to Canada |

## The 5 numbers to compare regions on

1. **33.9M SMEs, 99.8% of all EU enterprises, 63.5% of EU employment (2024, S1)** — the size of the prize, and proof SMEs are the market, not a niche of it.
2. **52.74% of EU enterprises use paid cloud, but Bulgaria 17.83% vs Finland 79.21% (2025, S2)** — a 61 pp intra-EU spread; you can pick your digitisation level within one regulatory regime.
3. **79.01% of EU enterprises have a website, small firms only 76.66% vs large 95.65% (2025, S2)** — the ceiling: a fifth of the market still has no site, and the size gap is where a simple product wins.
4. **UPI: 25,466.70 Mn transactions in October 2026 alone, 758 banks (2026, S6)** — India is one rail, one integration; also proof that near-zero-cost payments destroy software pricing power.
5. **Canada: 1,099,521 employer businesses, 98.2% small, 46.6% of private employment (2024, S4)** — the home-market baseline: Canada is ~3% of the EU's enterprise count, so no Canadian team can grow on Canada alone.

**Strongest digitisation gap country: Bulgaria.** Lowest paid cloud in the EU (17.83%), lowest social media (41.51%), near-lowest AI (8.55%) — a genuine greenfield (S2, 2025). But it is small and low-ARPU; for a 1–3 person team the *commercially* strongest gap is **Romania** (5.21% AI, 24.94% cloud, 31 pp gap between internet use and online buying — the second-widest in the EU after Bulgaria's 33 pp, S3 2025), and the largest *absolute* pool of undigitised firms is **Italy** (28% of internet users never bought online, S3 2025). Bulgaria is the steepest gap; Italy is the biggest one.

## Biggest unknowns

- **Pix volume/share** — the single largest hole; Brazil cannot be scored on payment friction without it.
- **Any SME count for US, Brazil, India, MENA** — four of six target regions have no denominator here; the comparison is currently EU-vs-Canada only.
- **Per-country digital-intensity index** (the one metric built for exactly this question) — Eurostat page 404'd.
- **Local vertical-SaaS competitors** — zero confirmed names; the Brazil finding is a state-subsidy substitute, not a competitive map.
- **Whether "SME" means the same thing across S1/S4/S5** — Eurostat excludes agriculture and public admin and counts employer enterprises; ISED counts employer businesses only; World Bank's 90% is a global round number with no year.
