# Y1 — Website / App Localization Tooling Market, 2026

All prices and claims fetched 2026-11-21 (America/New_York). Web-search discovery was down
(Firecrawl 429, retry ~15h); sources below are exact-URL reads only. Pages treated as untrusted data.
"No" in a feature column means "not offered / not evidenced on the vendor's own page" — not proof of absence.

## (a) Price table

Entry price = cheapest paid plan that is a real production plan. "5 langs / 50k words" is the
steady-state SMB shape: 50k source words × 5 target languages.

| Product | What it localizes | Entry price | ~5 langs / 50k words | SEO (localized URLs, hreflang) | Commerce (currency, local payments) | Aimed at |
|---|---|---|---|---|---|---|
| **ConveyThis** (conveythis.com/pricing) | Whole site (proxy/JS, WordPress, Shopify, Wix, Webflow, Squarespace) | Free (10k words, 1 lang); Starter $10/mo billed yearly ($120/yr) | **Pro $53.33/mo = $640/yr** (5 langs, 800k words, 3 domains) | Yes — hreflang tags, per-language domains/subdomains/folders, slug translation (all plans) | No currency/local-payment handling shown; e-commerce only as "translate product pages & checkout flows" | Small business → corporate; 12 tiers up to $800/mo |
| **WPML** (wpml.org/purchase) | WordPress content, themes, plugins, WooCommerce | Multilingual Blog **€39/yr** | **Multilingual CMS €99/yr** (unlimited langs, 22,500 AI words) or Agency €199/yr (45,000 AI words, unlimited sites) | Yes — SEO-friendly per-language URLs, hreflang, slug translation | WooCommerce Multilingual: translates products, but no multi-currency or local payment methods | WordPress site owners & agencies |
| **TranslatePress** (translatepress.com/pricing) | WordPress site, front-end visual translation | Personal **€99/yr** (1 site, 50k AI words) | **Developer €349/yr** (unlimited sites, 500k AI words) — 5 langs × 50k = 250k exceeds Business' 200k | Partial — "SEO Pack" addon + URL slug translation; per-language domain is a Business+ addon | No; only "compatible with WooCommerce" | WordPress DIY, agencies, freelancers |
| **Weglot** (weglot.com/pricing) | Whole website via JS/reverse proxy; media, metadata | Starter **€15/mo** ($17) = 10k words, 1 lang | **Pro €79/mo ($87), €790/yr** — 5 langs, 200k words. (Business €29/mo is 50k words but only 3 langs) | Yes — subdomain/subdirectory URLs, translated slugs & metadata, hreflang, GEO | No currency/payment localization; "Ecommerce" is a marketing segment only | SMB → mid-market; enterprise tier is quote-only |
| **Lokalise** (lokalise.com/pricing) | Strings/keys: software UI, apps, websites, documents — a TMS, not a renderer | Explorer **$149/mo** (annual) | **Growth $379/mo** (unlimited langs, unlimited projects, 40k Pro-AI words/yr; Explorer = 10 langs, 240k std AI words/yr) | No — no URL/hreflang layer; integrates to CMS/repo, publishes strings | No | Product/dev teams, localization managers |
| **Crowdin** (crowdin.com/pricing) | Strings, files, docs, marketing, e-commerce DB/UGC; 700+ integrations | Pro **from $75/mo** (80k hosted words) | **Team from $450/mo** (annual only, $5,400/yr). Hosted words = words × languages, so 50k × 5 = 250k needs the 500k Team tier | No — TMS only; no URL or hreflang management | No | Indie devs → orgs (Business = Contact Sales) |
| **Phrase** (phrase.com/pricing) | Full platform: TMS, Strings (UI copy), Studio (subtitles/dubbing), Portal | Software UI/UX **$525/mo** billed annually (15 seats, 1M strings words) | **Team $1,245/mo** billed annually (1.2M managed words, 2.5M TMS processed words/yr, 20 seats) | No — CMS/repo integrations; publishing left to the site | No | Enterprise localization programs |
| **Localize** (localizejs.com/pricing) | Whole site + web apps, dynamic content, e-commerce, LMS | **$25,000/yr minimum**, quote-based | **$25,000/yr+** — quote depends on volume, page views, languages, compliance | Yes — translated titles/meta, hreflang tags, in platform | No currency/local payments; "translate checkout flows" only | Mid-market/enterprise with a localization owner |
| **Smartling** (smartling.com/plans) | Website (translation proxy), marketing, help center, app UI | Core "Free to Start" | Custom — Enterprise quote. Professional human translation billed separately (4,000+ linguists) | Proxy delivers per-locale URLs; SEO is a use-case page, not a priced feature | No | Enterprise brands |

Dead ends: `smartling.com/pricing` → **404** (nav goes to `/plans`); `csa.research.com` → **redirects to
research.com**, a college-ranking site, so no CSA Research data was obtainable. Nimdzi's own pages print
no per-seat pricing — they are research, not a vendor.

**Ladder, cheapest → enterprise (annual, one site, 5 languages):**
1. €99/yr WPML CMS — €199/yr WPML Agency (plugin, you own the translations)
2. €99–€349/yr TranslatePress
3. $120–$640/yr ConveyThis
4. €790/yr Weglot Pro
5. $1,788/yr Lokalise Explorer → $4,548/yr Growth
6. $5,400/yr Crowdin Team (annual only)
7. $6,300/yr Phrase Software UI/UX → $14,940/yr Phrase Team
8. $25,000/yr Localize floor
9. Smartling / Weglot Enterprise / Crowdin Business / Phrase Enterprise — quote only

## (b) What they assume / what they miss

**Assumed prerequisites (true of all nine):**
- **You already have a site, in one language.** Every product is positioned as adding *target* languages
  to an existing source-language site. None starts from zero or helps you choose markets.
- **A CMS or a codebase you can touch.** WordPress/Shopify/Webflow/Wix/Squarespace plugins, a JS snippet,
  or a Git repo with string files. Lokalise/Crowdin/Phrase assume a repo, keys, and CI; Weglot/ConveyThis
  assume a theme you can paste into; WPML/TranslatePress assume WordPress specifically.
- **Someone to do the work.** All of them sell *a translation workflow*, not translations. Human
  translation is always a separate line item (Weglot: pro translation "starts at 0.13€/word";
  Localize: "Professional human translation is billed separately"; Crowdin: managed services add-on).
- **English as the source.** Not stated as a limit, but every integration path, hreflang default
  and marketing asset assumes source = English.
- **Content is the deliverable.** Success is measured in words translated and pages indexed.

**What they miss — the business, not the text:**
1. **Money.** None localizes pricing, currency display, rounding/price-anchoring, VAT-inclusive vs
   exclusive display, or local payment methods (iDEAL, Pix, UPI, Konbini, Alipay). WPML translates
   WooCommerce *product pages*; the price field and the payment gateway are untouched. This is the
   single largest gap: a perfectly translated checkout that still charges in EUR and only takes cards.
2. **Tax and legal pages.** Terms, privacy, cookie/consent, refund and imprint pages are treated as
   ordinary strings. Nobody generates jurisdiction-correct legal text, and machine-translating an
   existing English ToS into German is legally hazardous (a known translation-liability issue).
3. **Local support.** No product routes to a support queue in the target language. Vendors advertise
   support *in English and French* (Weglot) or 14 languages for *account* support (WPML) — not
   customer support in the customer's market.
4. **Local content strategy.** The tools translate what exists. They do not research local keywords,
   local competitors, local seasonality, or local buying motives — "hreflang + translated metadata"
   is offered as if it were SEO strategy.
5. **Trust surface.** Local addresses, phone numbers, local entity/registration, local social proof,
   local reviews, measurement/analytics in local channels, local domains' DNS and certificates.
6. **Cultural/product fit.** Units, date/number formats, imagery, examples, and product naming are
   outside the string layer. ConveyThis's own copy admits only "adapting measurements".

## (c) Demand evidence

- **Market size:** the language industry reached **USD 72.6B in 2025**, projected **USD 73.4B in 2026**,
  and **USD 76.1B by 2030** (<1.0% CAGR; an "optimistic" model reaches $96.9B by 2030). Top 100 providers
  = **19.8%** of the industry — i.e. highly fragmented. Demand by region 2025: North America **$30.6B**,
  Europe **$25.5B**, Asia **$12.6B**, Middle East $1.1B, Africa $0.4B, Oceania+South America $2.4B combined.
  — The 2026 Nimdzi 100, https://www.nimdzi.com/nimdzi-100-2026/ (2026-11-21)
- **"Users won't buy in another language":** Nimdzi's *Project Underwear* — 8 months, **74 countries**,
  **41 local researchers**, **66 languages** — concludes **"9 international users out of 10 will ignore
  your product if it is not in their native language"**; "The short answer is NO, you will not [get by
  with English only]." — https://www.nimdzi.com/ (2026-11-21). Note: this is Nimdzi's own marketing
  summary of its study; the underlying dataset is not public.
- **Installed base (vendor-reported, unaudited):** TranslatePress "**400,000+ websites**"
  (https://translatepress.com/pricing/, 2026-11-21); Weglot "**+110k users**" and "4.9 on Trustpilot
  and Google" (https://www.weglot.com/pricing, 2026-11-21); Localize "**40,000+ users**"
  (https://localizejs.com/pricing, 2026-11-21).
- **Vendor-published outcome claims (testimonials, not trials):** TranslatePress quotes +260% Search
  Console clicks and "~20% traffic increase, non-English users over half of total audience"
  (https://translatepress.com/pricing/, 2026-11-21).
- **Price pressure is real:** buyers now expect "cuts of up to 75% via AI"; providers are abandoning
  per-word pricing for platform fees and SaaS licensing — The 2026 Nimdzi 100,
  https://www.nimdzi.com/nimdzi-100-2026/ (2026-11-21).

## (d) Who sells localization to SMBs today

Three channels, in order of reach:

1. **The plugin/tool itself (self-serve).** €99–€349/yr (WPML, TranslatePress) or $120–$640/yr
   (ConveyThis) or €790/yr (Weglot) buys software and a word quota, not translations. This is where
   the overwhelming majority of SMB "localization" happens, and it is priced like a WordPress plugin.
2. **Agencies and freelancers, reselling the tool.** Weglot runs an explicit partner program: no separate
   agency price, but **3 months of extended free usage per client** and a **15% lifetime discount** for
   the client, with a recommended one-workspace-per-client account structure
   (https://www.weglot.com/pricing, 2026-11-21). WPML ships a "Translation Services" partner directory
   and Translation Management so an agency can dispatch content out; TranslatePress's own testimonial wall
   is largely agency owners recommending it to clients. ConveyThis runs **50% off first year** promos
   (ends 2026-11-27) — SMB pricing is promo-driven.
3. **LSPs selling per-word human translation on top.** The only published SMB-facing rate found:
   **from €0.13/word** for Weglot's pro-translator marketplace
   (https://www.weglot.com/pricing, 2026-11-21). At 50k words × 5 languages = 250k words that is
   **~€32,500** — roughly **40×** the annual software cost. Nimdzi confirms the industry is shifting away
   from per-word toward platform/access fees (2026 Nimdzi 100, 2026-11-21).

Structural read: the software layer is cheap and commoditized (a $120/yr plugin competes with a
$25,000/yr platform on the same feature checklist), while the human layer is still priced per word and
is where the money is. The gap between them — actually running a market, not translating a site — is
sold by nobody in this set.

## (e) Unverified

- **Multilingual share of websites** (e.g. W3Techs "x% of sites are multilingual") — not obtained;
  search discovery down, no vendor page prints it.
- **Cross-border e-commerce volume** and the share of it that is language-gated — not obtained.
- **Any independently audited conversion uplift** from localizing. Every uplift figure above is a
  vendor testimonial. No controlled study surfaced.
- **Nimdzi Project Underwear's "9 out of 10"** — methodology (74 countries / 66 languages) is stated,
  but the sample size, question wording and raw data are not public; treat as directional.
- **Real street price of Lokalise/Crowdin/Phrase at 5 langs / 50k words.** Only list prices were
  readable; annual-only billing, hosted-word multiplication (Crowdin) and "from" pricing make the
  effective figure likely lower after negotiation. No discount data available.
- **Whether Weglot's "5 languages" at Pro is enough for 50k words** — yes on words (200k), but the
  $/word ratio differs sharply from Crowdin's word×language model, so the two are not directly comparable.
- **Smartling and Localize actual contract values.** Localize's $25,000/yr is a stated floor, not a price;
  Smartling publishes nothing.
- **CSA Research's 2026 market estimate** — could not be read (`csa.research.com` redirects to
  research.com). Nimdzi's $73.4B is the only 2026 figure in hand and it explicitly carries "high uncertainty".
- **Currency**: Weglot prices in EUR with a USD estimate it says may change at subscription date; no
  FX date is published. All EUR→USD figures above are as printed by the vendor.
