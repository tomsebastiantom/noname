# Y2 — Is "go multilingual / multi-country" a live buying trigger for SMBs in 2026?

**Question:** who is *forced* to localize, *why*, and *what do they pay for it*?
**Collected:** 2026-11-21. Method: `read_page` direct fetches only (Firecrawl discovery down, 429, retry ~15h; every fetch fell back to local engine). 19 attempts, 5 dead (listed at bottom). All numbers below are as printed by the source on the date shown.

---

## (a) Demand evidence table

| Claim | Number | Source | Date |
|---|---|---|---|
| Intl. users who ignore a product not in their native language | **9 out of 10** (methodology: 8 months, 74 countries, 41 local researchers, 66 languages; sample size **not printed**) | [nimdzi.com](https://www.nimdzi.com/) (Project Underwear, homepage summary) | fetched 2026-11-21 |
| Benchmark survey panel behind "Can't Read, Won't Buy" (B2C) | **9,909 consumers in 33 markets** | [csa-research.com](https://www.csa-research.com/) | fetched 2026-11-21 |
| Benchmark survey panel (B2B) | **1,000+ business buyers in 28 markets** | [csa-research.com](https://www.csa-research.com/) | fetched 2026-11-21 |
| Languages controlling ≥1% of global online GDP | **17 languages only** (concentration of digital opportunity) | [csa-research.com](https://www.csa-research.com/) | fetched 2026-11-21 |
| EU internet users who bought online (base for any cross-border claim) | **78%** in 2025, up from 62% in 2015 (+16pp/10y) | [Eurostat, E-commerce statistics for individuals](https://ec.europa.eu/eurostat/statistics-explained/index.php?title=E-commerce_statistics_for_individuals) | data extracted Feb 2026 |
| Eurostat e-commerce survey size (EU) | **~330,000 individuals / ~172,000 households** aged 16–74 | same Eurostat article | data extracted Feb 2026 |
| Quebec French-language complaints to OQLF | **9,125 reports 2023–24, +33% vs prior year** (6,884 in 2022–23) | [Nimdzi, Quebec Language Regulations](https://www.nimdzi.com/quebec-language-regulations/) | 2025-06-05 |
| Complaints against **out-of-province** businesses | **467**, more than doubled in 5 years | same Nimdzi article (citing OQLF/CityNews/Montreal Gazette) | 2025-06-05 |
| Mix of OQLF complaints | **34%** language services, **27%** websites/commercial documents, **20%** public/commercial displays | same Nimdzi article | 2025-06-05 |
| Fines actually imposed (Quebec) | **CAD 29,500** on **14 businesses**, **18 violations** since Jan 2023; 8 fines re publications/websites; **CAD 700–30,000** per first offence | same Nimdzi article | 2025-06-05 |
| Localization tool used by SMBs | **+110k users**, 4.9 Trustpilot/G2, "website translation leader on G2 for 4 years" | [weglot.com/pricing](https://www.weglot.com/pricing) | fetched 2026-11-21 |

**Read:** the *demand* side is well-attested only at the level of "consumers/buyers prefer and require their own language" (9/10, 9,909-consumer panel). The *transaction* side — how many SMBs actually bought — has no public count; only tool-vendor user counts (+110k) and enforced-complaint counts (Quebec).

---

## (b) Legal triggers (hard, dated)

1. **Canada — Official Languages Act, Part IV (ss. 27–30).** Federal institutions must serve the public "in either official language" and take **"appropriate measures... including the provision of signs, notices and other information"** to make that known (*active offer*, s. 28); signs identifying offices **must carry both languages** or a twin sign of equal prominence (s. 29); communications must use media that reach the public "in the official language of their choice" (s. 30). Act current to **2026-10-29**, last amended **2025-06-20**. → [laws-lois.justice.gc.ca](https://laws-lois.justice.gc.ca/eng/acts/o-3.01/page-3.html). *Scope note: binds federal institutions (and bodies serving on their behalf), not private SMBs generally.*
2. **Quebec — Charter of the French Language as amended by Bill 96 (2022).** Applies to **any** business whose site/campaigns are accessible to Quebec residents and involve commercial activity, **including e-commerce, even with no Quebec office or staff**. All Quebec customers must get product info, promotional material and **contracts in French**, at least as prominent as other languages. Since **2025-06-01**, descriptive terms inside non-French trademarks must be translated. **25+ employees in Quebec → OQLF registration.** Enforcement is real and quantified (see table above): complaints are anonymous and online. → [Nimdzi guide](https://www.nimdzi.com/quebec-language-regulations/) (2025-06-05). *This is the sharpest SMB trigger found: it reaches foreign online sellers.*
3. **EU — no single harmonized language mandate, by design.** Consumer Rights Directive 2011/83/EU recital **(15)**: "This Directive should not harmonise language requirements applicable to consumer contracts. Therefore, **Member States may maintain or introduce** in their national law language requirements regarding contractual information and contractual terms." Recital (5) notes cross-border distance selling potential "is not fully exploited." Consolidated version **27/09/2026**. → [EUR-Lex 32011L0083](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32011L0083). *Implication: EU localization demand is 27 national regimes, not one — and it is a contract-information duty, not a website duty.*
4. **SEO / discoverability (soft but universal).** Google requires explicit `hreflang` annotation to serve the right language/region variant; each language version must list itself **and all others**, and **"if two pages don't both point to each other, the tags will be ignored."** Untranslated main content is *not* a duplicate; translated main content is. → [Google Search Central](https://developers.google.com/search/docs/specialty/international/localized-versions) (fetched 2026-11-21). This makes multilingual a *technical* requirement with a correctness failure mode, not a legal one.
5. **Standards layer (not a trigger).** W3C i18n Activity exists to make Web tech work "regardless of their language, script, or culture" — no compliance obligation, no numbers. → [w3.org/International](https://www.w3.org/International/). Low value for demand sizing.

---

## (c) The LSP / agency channel

- **Two-tier supply:** enterprise work flows through ranked LSPs (CSA Research **Verified Top 100™**, 2026 edition live; Nimdzi 100 ranks top 100 by revenue) while SMB work flows through **SaaS subscription + per-word overflow**. → [csa-research.com](https://www.csa-research.com/), [nimdzi.com/nimdzi-100](https://www.nimdzi.com/nimdzi-100/).
- **What SMBs actually pay (published list prices, Weglot, 2026):** Free 2,000 words/1 language → **Starter €15/mo** (10k words, 1 lang) → **Business €29/mo** (50k words, **3 languages** — explicitly "for small businesses ready to go multilingual on a real site") → **Pro €79/mo** (200k, 5 lang) → **Advanced €299/mo** (1M, 10 lang) → **Extended €699/mo** (5M, 20 lang). Human overflow: **from €0.13/word**. Professional partner terms: 15% lifetime client discount, 3 months extended free usage. → [weglot.com/pricing](https://www.weglot.com/pricing) (fetched 2026-11-21).
- **CSAs/LSPs still own the compliance work** where law bites: Nimdzi's Bill 96 checklist pushes "native linguists", fr-CA hreflang, and warns "now is not the time for unvetted, raw machine translation" — i.e. the legal trigger, not the growth pitch, is what upgrades an SMB from MT subscription to human LSP spend. → [Nimdzi](https://www.nimdzi.com/quebec-language-regulations/) (2025-06-05).

---

## (d) Unverified / blocked (do not cite as fact)

- **Cross-border share of e-commerce, growth rate, and lead markets: NOT OBTAINED.** ECDB homepage prints no figures (product/ methodology pages only); Shopify enterprise blog URL 404s; Statista skipped as instructed; the Eurostat individuals article covers domestic+cross-border buying but **prints no cross-border split** in its text. This is the single biggest hole against the brief.
- **A 2025–26 consumer study with a *printed* sample size and a refusal-to-buy percentage: NOT OBTAINED.** CSA's "Can't Read, Won't Buy" percentages sit behind a client login; the press-release URL 404s (redirects to `/l/media/Can-t-Read-Won-t-Buy`). Nimdzi's 9/10 claim prints methodology but no n. Treat "9 in 10" as a consultancy claim, not a survey statistic.
- **Number of LSPs / freelancers worldwide and the 2026 market size in currency: NOT OBTAINED.** Nimdzi 100 landing page advertises "Market Growth and Forecast 2018–2030" and prior-year reports but prints no number; CSA's "Language Services Market" report is client-only. Nimdzi's article "How Many Language Service Providers Are There in the World?" (16 Feb 2023) exists but was not fetched.
- **Per-word market rates:** only one printed data point (Weglot's **from €0.13/word** for pro translation). No ProZ/industry rate card retrieved — no average, no language-pair breakdown.
- **SMB case studies with revenue/order lift numbers: NOT OBTAINED.** No vendor case-study page with hard before/after metrics was fetched; the only SMB-scale evidence is subscription tier design and the 110k user count.
- **Quebec official sources blocked:** `quebec.ca` language-requirements page **404s**; `oqlf.gouv.qc.ca` and `legisquebec.gouv.qc.ca` both return **403 CloudFront block**. Bill 96 detail therefore rests on a secondary source (Nimdzi) citing OQLF data — verify against the Charter text before publishing.
- **Dead URLs:** quebec.ca/en/.../language-requirements (404), shopify.com/enterprise/blog/international-ecommerce (404), nimdzi.com/project-underwear/ (404), csa-research.com/Blogs-Events/.../Can-t-Read-Won-t-Buy (404), oqlf.gouv.qc.ca (403).

---

## Bottom line for the buying-trigger thesis

1. **Forced, provably:** Quebec (Bill 96) is the only trigger found that reaches an SMB with **no local presence** — website-accessible + commercial activity = obligation, with 9,125 complaints/yr, 467 against out-of-province sellers, and CAD 700–30,000 fines actually imposed. Canada's OLA forces bilingual *service delivery* but only on federal entities.
2. **Not forced, but expected:** hreflang/SEO correctness — a technical failure mode, universally applicable, zero legal weight.
3. **EU is 27 regimes, not one:** the CRD explicitly leaves language of contract to Member States, so "EU-compliant multilingual" is a per-country legal review, not a single purchase.
4. **Price points prove SMB accessibility:** €29/mo buys 3 languages / 50k words; €0.13/word for human overflow. Localization is now a *subscription line item*, which is exactly what makes it a plausible SMB buying trigger — but the buyer is persuaded by **fear of a complaint** (Quebec) far more than by "9 in 10 users" growth claims.
