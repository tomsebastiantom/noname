# Problem scan — where nobody is building, and what we could solve

**Date:** 2026-11-21 · **Method:** 25 funded vertical-software rounds, 20 non-AI launches, 12 verbatim complaints, one
blocked source list — see [Z1 launches](research/Z1-launch-and-complaint-scan.md) and
[Z2 vertical funding](research/Z2-vertical-funding-scan.md). Product Hunt and Reddit were blocked, Kickstarter rendered
empty; treat counts as a lower bound, not a census.

---

## 0. The finding that matters

**The money is going to the same five industries, and five industries got nothing.**

| Industry | Funded vertical-software rounds (5-day slice, Nov 2026) |
|---|---|
| Finance & insurance | **7** |
| Logistics & supply chain | **5** |
| Healthcare | **4** |
| Legal | **3** |
| Hospitality & food | **2** |
| **Education, agriculture, government, nonprofits, manufacturing** | **0** |

And the funded ones all sell the same shape: **a workflow desk on top of an existing system of record** — not a new
record, not a marketplace, not analytics (19 of 25 are per-seat workflow; **1 marketplace, 0 analytics**). Deal sizes
cluster at ≥$18M or ≤$11M with almost nothing at Series A; Q3 2026 saw **$5.69B across 40% fewer deals** than a year
earlier. Read it plainly: **capital is consolidating into a few verticals and a single product shape. Everything else is
being left alone — not because it is small, but because it is unfashionable and slow.**

For a factory that ships a vertical in days, "nobody is funding it" is the entry signal, not the warning.

---

## 1. Three patterns from the launches and complaints

**Pattern A — incumbent overkill.** People are not asking for more software; they are asking for *less* software than
the incumbent sells. Verbatim: a solo trainer building a gym platform because *"the big players (Mindbody, etc.) are
overkill and expensive for this market"*, and *"trainers still use spreadsheets"*
([HN, Jan 2026](https://news.ycombinator.com/item?id=46579190)). Same shape as a creator complaining that *"the only
options are Kajabi and Teachable, which are very restrictive … and not customizable"*
([HN](https://news.ycombinator.com/item?id=29275470)).

**Pattern B — escape from subscriptions.** The highest-engagement launch in the sample (743 points) is a free app built
because *"my $300 embroidery machine needed a subscription"* ([HN](https://news.ycombinator.com/item?id=50470488)). Next
to it: a $2.99 one-time electrical calculator, a $12→$29 one-time audio app. The sentiment is not "free", it is
**"don't rent me my own tools"** — which is an argument for an **own-it licence** (platform + hosting) rather than only a
monthly SaaS, and for annual billing.

**Pattern C — migration is a buying moment.** A launch called *ExitPath* (251 points) exports you out of Slack/Notion/
M365. People pay at the moment they decide to leave, not when they are comfortable. That turns "we will migrate you"
into a product, not a service footnote.

---

## 2. The opportunities, scored

Fit = how much of it the core already does. Reach = how few conversations it takes to find a buyer. Evidence = what the
scan actually shows.

| # | Opportunity | Who pays | Price | Fit | Reach | Evidence |
|---|---|---|---|---|---|---|
| 1 | **Migration off Kajabi / Duda / WordPress / Wild Apricot** into a clean platform | coaches, clubs, small businesses already paying an incumbent | **$2,500–$7,500** + subscription | **very high** — content model, layouts, commerce, tenants | high — the complaint is public and constant | ExitPath 251 pts; Kajabi "restrictive" quote |
| 2 | **Small clubs & member associations** (40–500 members): dues, events, directory, documents, per-chapter sites | club treasurer / secretary, association ED | **$99–$399/mo** | **very high** — members, payments, documents, roles | high — federations list them | zero funded rounds in nonprofits; Wild Apricot-class incumbents dated |
| 3 | **Training providers / trade schools**: course catalog, enrolment, certificates, payments | owner / registrar | **$199–$999/mo** | **very high** — catalog + checkout + records | medium — accreditation bodies | zero funded rounds in education |
| 4 | **HOA / condo boards**: dues, documents, requests, vendor records, per-building site | volunteer board / small manager | **$99–$399/mo** | high | medium — management companies | catalog-shaped, money moves, spreadsheet-run |
| 5 | **Dealer / distributor ordering portals** for SMB manufacturers | owner / sales manager | **$299–$1,500/mo** | high — price lists, reorder, per-dealer login | low-medium — trade associations | zero funded rounds in manufacturing |
| 6 | **Local media / niche publishers**: memberships + directory + events | publisher / editor | **$199–$999/mo** | high | medium | ad revenue collapse, no product team |
| 7 | **Small gyms / solo trainers**: schedule, members, payments, programming | owner-trainer | **$49–$149/mo** | medium — needs a scheduling engine | high — they are vocal online | Gymlocity launch quote; Mindbody overkill |
| 8 | **Field calculators & job records** for trades (electrical, plumbing, HVAC) | tradesperson | **$2.99 one-time → $9/mo** | medium — mobile-first | high — app-store friction is the distribution problem | Fazor $2.99; Play 12-tester complaint |
| 9 | **Food hubs / CSAs / farm boxes** | farm / co-op | **$99–$499/mo** | medium — needs recurring billing | low-medium — farming associations | zero funded rounds in agriculture |
| 10 | **B2B surplus / used-equipment listings** | dealer | **$199–$799/mo** | high — listings + inquiries | low-medium | 1 funded marketplace in the whole sample |
| 11 | **Franchisee intranet / per-location portals** | franchisor | **$299–$999/mo** | very high — multi-tenant, roles | low — long cycles | franchise counts verified earlier |
| 12 | **Clinic-network booking** | clinic network | **$299–$999/mo** | low — no calendar engine yet | medium | healthcare funded, but on claims workflows, not booking |

---

## 3. The three I would actually test, in this order

**1. Migration as the wedge (opportunity #1).** It is the only one where the buyer is *already paying* an incumbent, has
an active complaint, and the value is obvious in one sentence: *"We move you off Kajabi/WordPress/Duda onto your own
platform in a week, for $2,500, and you keep your content, pages and customers."* It monetises the platform immediately,
produces references per incumbent, and every migration teaches us the vertical behind it. The evidence for the buying
moment is the ExitPath launch; the evidence for the complaint is the Kajabi quote.

**2. Small clubs and member associations (#2).** The cleanest fit to the core (members = documents, dues = checkout,
directory = CMS, chapters = tenants), the incumbents are dated and per-seat, and one federation gives you 50 clubs. Price
at $99–$399/mo; sell annual (Pattern B).

**3. Training providers (#3).** Education got **zero** funded rounds, and the product is a catalog plus enrolment plus
certificates — exactly our primitives. Higher price than clubs, slower sales, better retention.

**Why not the others yet:** gyms and clinics need a scheduling engine we do not have; food hubs need recurring billing;
dealer portals need a sales motion we cannot run; publishers need a content operation.

---

## 4. The one-week validation loop (no code)

For the chosen opportunity, five calls:

1. **Two buyers in the niche** — ask what they pay today, what breaks, and what they would pay to have it done properly.
2. **One migration customer** — ask what they would pay to move off their current platform this month.
3. **One channel** (federation, association, accreditation body) — ask who their members complain about.
4. **The price question, out loud**: *"$2,500 to move you, then $199 a month — is that a yes this quarter?"*
5. **Record the number, not the vibe.** Pass = one person says yes to a price, or two name a current cost ≥ $1,200/yr.

**The rule from [VERTICALS-PLAYBOOK](VERTICALS-PLAYBOOK.md) still applies:** the first vertical must be paid for before the
second is built. The scan gives options; only a buyer gives permission.

---

## 5. What this scan cannot tell you

- **Product Hunt, Reddit and Kickstarter were blocked**, so the launch sample is HN/Indie-Hackers-shaped and skews
  technical. A consumer or local-business niche could be invisible here.
- **The funding counts are a 5-day slice** (Nov 16–20 plus an Oct 28 tail), not a six-month census; treat the zeros as
  "nobody we could see", not "nobody exists".
- **Points are not revenue**, and only two launches published a price. Every "who pays" column is inferred from the
  landing page.
- **The zero-funded sectors may be funded non-dilutively** (SBIR, state contracts, co-ops) — which would make them
  *better* targets for us than for a VC, but the scan cannot see that money.

---

## 6. Sources

- [Z1 — launches and complaints](research/Z1-launch-and-complaint-scan.md) · [Z2 — vertical funding](research/Z2-vertical-funding-scan.md)
- Complaint threads: [embroidery subscription](https://news.ycombinator.com/item?id=50470488) ·
  [Kajabi restrictiveness](https://news.ycombinator.com/item?id=29275470) ·
  [gym software for small gyms](https://news.ycombinator.com/item?id=46579190)
- [YC Requests for Startups, Winter 2027](https://www.ycombinator.com/rfs) — asks for govtech, air-gapped AI, vertical
  foundation models, "the $15-an-hour expert"
