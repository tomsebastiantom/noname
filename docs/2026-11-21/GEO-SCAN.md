# Geo scan — where the buyers are, and the location layer we don't have

**Date:** 2026-11-21 · **Two readings of "geo", both answered here:** (1) **where** to sell — which geographies have
buyers we can reach; (2) **location as a feature** — what "geo" products (directories, locators, service areas) need from
the platform. Evidence: [G1 geo market data](research/G1-geo-market-data.md) (Eurostat, ISED, NPCI; Pix dashboards were
JS-only and could not be read).

---

## 1. Where the buyers actually are

| Market | Small businesses | Digitisation | Read |
|---|---|---|---|
| **EU** | **33.9M SMEs = 99.8% of enterprises, 63.5% of employment** (2024) | **Cloud 52.7% average but Finland 79.2% vs Bulgaria 17.8% — a 61-point spread inside one regulatory regime**; website 79.0%, small firms 76.7% vs large 95.7% | The single biggest pool, and **not one market** — the spread is the whole story |
| **Canada** | **1.10M employer businesses, 98.2% small** (2024) | high | ~3% of the EU count. **A testbed, not the growth market** |
| **US** | not retrieved | high | biggest wallet, most competition, easiest to reach |
| **India** | not retrieved | **UPI: 25,467M transactions in Oct 2026 alone, 758 banks live** | one payment rail to integrate, but price-sensitive and crowded |
| **Brazil / LATAM** | not retrieved | unknown — **Pix statistics unreadable (JS dashboards)** | **cannot be scored**; Sebrae gives micro-firms free invoicing and finance tools, anchoring willingness-to-pay near zero |
| **MENA** | not retrieved | high budgets, gov digitisation | relationship sales; 8h from Toronto |

**The uncomfortable arithmetic:** Canada is where we are; the EU is ~30× the business count. Any plan that says "start in
Canada" is a learning plan, not a revenue plan — and any plan that says "Europe" without a country is a plan to be
average everywhere.

---

## 2. Two axes that decide the order

**Axis A — reachability from a 1–3 person team in Toronto:** US > Ireland/UK > EU > LATAM > India. (Timezone, language,
payment rails, procurement friction, support hours.)

**Axis B — digitisation gap (opportunity):** steepest in **Bulgaria** (17.8% paid cloud, 8.6% AI), commercially strongest
in **Romania** (5.2% AI, 24.9% cloud, 31-point gap between internet use and online buying), and the **largest absolute
pool in Italy** (28% of internet users have never bought online). Steepest ≠ biggest ≠ richest.

**Put together, the order is:**

| Priority | Market | Why | How |
|---|---|---|---|
| 1 | **US + Canada** | same rails, same hours, highest willingness to pay; Canada for proof, US for volume | direct outbound |
| 2 | **Ireland / UK** | English, 5h offset, SMB-heavy, no localisation cost | direct + one partner |
| 3 | **One EU country, chosen on evidence** — Italy (absolute pool) or Romania (growth + gap) | 33.9M SMEs; the spread means a country-specific vertical can win | partner who already sells there |
| 4 | **India** | UPI is one integration, but ARPU is low and local players are strong | only with a partner |
| 5 | **LATAM** | unscoreable until Pix and Sebrae-style free tools are understood | defer |

**The rule:** never sell "Europe". Sell to **one country's** association, with **one** local payment method and **one**
partner. The EU's 61-point digitisation spread means a product that is obvious in Milan is irrelevant in Helsinki.

---

## 3. The location layer we don't have (this is the bigger opportunity)

Verified in the repo: **there is no geo primitive** — no latitude/longitude, no address field, no map, no proximity or
radius search. For a platform whose best verticals are directories, marketplaces and multi-location brands, that is the
missing piece, and it is small work:

| Primitive | What it unlocks |
|---|---|
| Address + lat/lng on any document | store locators, listings, service areas, franchise maps |
| **Proximity search** (`near`, radius, sort by distance) | "plumbers near me", "clinics in my city" — the query every local directory lives on |
| **Per-location pages** generated from data | one page per branch/store/unit, with its own content and schema |
| **Geo sitemaps + structured data** | local SEO, which is the only acquisition channel a directory has |
| **Service-area definitions** (polygon or postcode list) | "we serve these 40 postcodes" — required by home services |

**Five products (and one to avoid) that become sellable the day this exists:**

| Product | Buyer | Price | Fit after the geo layer |
|---|---|---|---|
| **Multi-location brand locator + per-location pages** | franchise / retail / clinic network | $299–$999/mo | **very high** — multi-tenant + locations + content |
| **City / regional directory** | local media, associations, entrepreneurs | $199–$799/mo | **very high** — the vertical #2 from the playbook |
| **Franchise locator** (part of the franchise vertical) | franchisor | included in the vertical | very high |
| **Tourism / activity guide** (city, region) | tourism boards, operators | $199–$599/mo | high — catalog + geo |
| **Service-area marketplace** | home services | $299–$999/mo | medium — still needs scheduling |
| ~~Real-estate portal~~ | — | — | **no** — listing data is licensed, not built |

**The honest prioritisation:** the geo layer is a **1–2 week build** that turns "directory" from a demo into a product,
and it is the cheapest way to make vertical #2 cheaper than vertical #1 — which is the whole factory thesis.

---

## 4. What I would do

1. **Add the geo layer** (address + lat/lng, proximity query, per-location page generation, geo sitemap, service areas).
   It is the single highest-leverage feature for the next three verticals, and it is small.
2. **Sell vertical #1 and #2 in US + Canada first**, with UK/IE as the first expansion — same language, same hours, no
   new payment rails.
3. **Pick one EU country on evidence** (Italy for absolute pool, Romania for growth) and enter with a partner, not alone.
4. **Defer India and LATAM** until a partner with local rails appears — and do not quote LATAM numbers until Pix is read.

---

## 5. What would make this wrong

- **The geo layer ships but nobody searches by proximity** → the directories we sell are "best of" lists, not maps; then
  the layer was nice-to-have. Test: ask three directory buyers whether "near me" is their main query.
- **US demand is there but competition is brutal** → the vertical must be one where the incumbent is a spreadsheet, not
  Yext/Uberall.
- **The EU partner never appears** → Europe stays a research file, not a market. That is an acceptable outcome; chasing
  it alone is not.

---

## 6. Sources

- [G1 — geo market data](research/G1-geo-market-data.md) — Eurostat SBS 2024 (33.9M SMEs), Eurostat digital economy 2025
  (cloud 52.74%, website 79.01%, country spread), ISED 2024 (Canada 1,099,521 employer businesses), NPCI UPI Oct 2026
  (25,466.70M transactions, 758 banks).
- Repo check: `packages/**` has **no** latitude/longitude, address, map or radius primitive (grep, 2026-11-21).
- [PROBLEM-SCAN.md](PROBLEM-SCAN.md) — where the unfunded industries are; [VERTICALS-PLAYBOOK.md](VERTICALS-PLAYBOOK.md) —
  catalog-vs-calendar rule.
