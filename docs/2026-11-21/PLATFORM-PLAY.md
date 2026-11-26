# The platform play — sell the time, to someone who is starting something

**Date:** 2026-11-21 · **Status:** replaces the recommendation in
[`MARKET-ANALYSIS-WHERE-TO-SELL.md`](MARKET-ANALYSIS-WHERE-TO-SELL.md), which the owner rejected the same day ·
**Records:** [D6 and D7](DECISIONS-AND-SCOPE.md) — attestation is internal release engineering and never customer-facing,
and the buyer is someone starting a business, not an agency.

**The thesis this document tests, in the owner's terms:** building a platform business — a doctor-appointment site, a
Shopify-for-X, a marketplace — takes months of work and testing even with AI code generation. This platform already has
the undifferentiated 80%. So the buyer is someone who *wants to do something*, and what they buy is **time**: they get a
running business system and start, instead of spending the next six months building one.

**What this document owes you, in order:** proof that the time claim is real (§1), what the market already charges for
the same promise (§2), what 2026 funding actually says about who is building this stuff (§3 — it is not all good news),
who pays and how much (§4–§5), which vertical to ship first (§6), and the two-week test that settles it (§7).

---

## 1. The time claim is true, and the best evidence comes from a competitor

Sharetribe — fifteen years selling "start a marketplace" software — published their own attempt to build a marketplace
by vibe-coding with AI. Their result, in their words: **60+ hours to get a first version, then an estimated 100–200 more
hours before it could take real money**; a checkout that let someone book a sauna for **$1**; the same bug declared
fixed **seven times** ([Sharetribe, updated 2026-09-18](https://www.sharetribe.com/academy/can-you-vibe-code-a-marketplace/)).
That is **160–260 hours ≈ 4–6.5 full-time weeks for a domain expert**, before the business earns a cent — and the same
page prices custom development at **6+ months**.

So the claim "AI can build anything, therefore nobody needs us" is false in practice: AI shortens the first draft and
does almost nothing for the parts that make it a business — auth, admin, permissions, payments, refunds, inventory,
multi-tenancy, deploys, support. That is exactly the layer this platform ships.

**Why the time claim is the right pitch and the old one was not.** "Provable release" asked a buyer to care about a
category that does not exist yet for websites (see pass 1–2). "This saves you 160–260 hours and four months of testing"
asks them to compare against something they already feel. One needs a new idea; the other needs a calendar.

---

## 2. What the market already charges for the same promise

Two price layers, and the gap between them is where this business lives.

| Product | What the buyer gets | Price | Source |
|---|---|---|---|
| Sharetribe Build | Marketplace you configure, hosted | **$39/mo** | [pricing](https://www.sharetribe.com/pricing/) |
| Sharetribe Live | Live marketplace, white-label, no transaction fee | **$199/mo annual, $259 monthly** | same |
| Teachable Starter | Course business, hosted | **$39/mo + 7.5% of sales** | [pricing](https://www.teachable.com/pricing) |
| Thinkific Start / Expand | Course + community business | **$109 / $499 per month**; company ARPU **$187/mo** | [pricing](https://www.thinkific.com/pricing) |
| Fresha | Salon/clinic bookings | **CA$29.95/mo** + 20% of first-client spend | [pricing](https://www.fresha.com/pricing) |
| Jobber | Home-service ops | up to **$499/mo** on the top tier | [pricing](https://www.jobber.com/pricing) |
| Calendly | Scheduling seats | **$10–$15/seat/mo**, Enterprise ~**$15k/yr** | [pricing](https://calendly.com/pricing) |
| ShipFast / supastarter / MakerKit | Code to skip the setup, **you** host and run it | **$199–$249 one-time** / **$349–$1,499** / **$349 list** | [shipfa.st](https://shipfa.st/), [supastarter](https://supastarter.dev/), [makerkit](https://makerkit.dev/pricing) |
| CodeCanyon "clone" scripts | A downloaded script | **$19–$89**, 3,600+ items | [CodeCanyon](https://codecanyon.net/category/php-scripts) |

**Read the two cliffs.** Self-serve platforms cap out around **$39 to start and $199–$259 once you are live** — Sharetribe
has 1,500+ founders over 15 years and still prices there, so that is the market's ceiling for "a marketplace you
configure yourself". Above that, the only things that sell are **complete vertical businesses** (Jobber at $499,
Thinkific at $499, Fresha's payment share) or **code you own** at a one-time $199–$1,499.

**The hole (in the vendors read here — search was down, so treat it as a hypothesis, not a survey):** none of them sells
*"we stand up your business, on your domain, with the admin, payments and operations, and run it for you"* between
$259/mo and $499/mo — and none sells it as a **done-with-you launch**. Dev shops sell that as custom work at custom
prices; nobody productises it at a fixed price. That is the SKU in §5.

---

## 3. What 2026 funding says — including the part you will not like

Counted from 32 funding headlines read on 2026-11-21 ([W1](research/W1-funding-landscape-2026.md)):

- Money is in **AI infrastructure, models, chips, robotics, defence and agent identity**, not in application-layer
  platforms. Only **4 of 32** headlines were application-layer platforms, and **none** was a booking, scheduling,
  restaurant-ordering or vertical-CMS company.
- The **storefront layer is being absorbed** by the AI channels: Shopify Canvas builds a store by chatting (2026-10-01),
  Shopify opened checkout to browser agents (2026-09-28), ChatGPT Wallet (2026-11-13), Google Universal Cart
  (2026-10-15), TikTok Shop's standalone app (2026-11-05). Squarespace cut **19%** of staff (2026-11-02).
- The indie tier is real but thin: Indie Hackers' top verified revenues run **$822k/mo (Ghost) down to $85k/mo at #15**,
  and the modal 2026 launch is a few hundred installs and single-digit paid users.
- YC's current Requests for Startups ([Winter 2027](https://www.ycombinator.com/rfs)) asks for space, robotics, vertical
  foundation models, AI for City Hall, air-gapped AI — **not** another storefront.

**What survives from that, and it is the useful part:** demand for portals, bookings and order flows did not disappear —
it moved *inside* vertical AI and regulated workflows, where a domain operator embeds the software in their own business.
Those buyers do not want to configure a marketplace; they want their clinic/association/agency to have one.

So the honest correction to "clone a big site" is this: **a clone sold to a stranger with no audience is the worst
version of the idea. The same capability, sold to someone who already has the audience, is the best version.** Software
is the smaller half of launching a platform business; the other half is supply, demand and trust. Sell to whoever
already has the other half.

---

## 4. The three buyers, ranked

| Buyer | What they bring | What they will pay | Reach | Verdict |
|---|---|---|---|---|
| **Operator with existing demand** — association, local media brand, clinic network, franchisee group, niche community, rental fleet | Audience or supply, a brand, a reason to transact | **$2.5k–$15k setup + $500–$2,500/mo** | 20–30 named accounts per vertical; warm intros through the trade body | **Entry.** They can monetise the week it launches, so the time saving is worth money immediately |
| **Seed-stage vertical software/AI company** | Funding, a team, urgency | **$500–$3,000/mo**, 3–6 month cycle | accelerator cohorts, founder communities | **Second.** They may build on Next.js instead; our value is only the multi-tenant + CMS + commerce layer they would otherwise spend 4 months on |
| **Indie founder / no-code builder** | Nothing but intent | **$39–$299/mo**, and Sharetribe already owns the floor | Product Hunt, r/SaaS, Indie Hackers | **Not the entry.** 1,500+ competitors, unknown churn, support burden per dollar is the worst of the three |

**The qualification question that does all the work:** *"How would you get your first 50 customers?"* If they have an
answer that does not include "SEO" or "viral", they are a buyer. If they don't, they are a hobbyist with a credit card,
and the platform cannot fix that.

---

## 5. What to sell — three SKUs, one motion

| SKU | What it is | Price | Why it exists |
|---|---|---|---|
| **Launch** | Done-with-you: we stand up their branded platform on their domain, load their data, hand over the admin. Two weeks. | **$7,500** ($2,500 for the assisted self-serve version; $15k+ for a custom vertical) | Cash on day one, and it forces us to learn the vertical. A dev shop quotes 6+ months; Sharetribe's own custom-dev estimate agrees |
| **Run** | Hosting, updates, support, analytics, agents, up to 5 locations/tenants | **$799/mo annual, $999 monthly** | Recurs. Sits above Sharetribe's $199–259 because it includes the site, admin, commerce and operations, not just the marketplace engine |
| **Network** | Unlimited tenants, white-label, partner margin, priority support | **$2,500/mo** | For the operator who resells (this is where agencies re-enter — as customers of Network, never as the wedge) |

**Year-one arithmetic, deliberately unheroic:** 8 Launches ($60k) + 8 Run subscriptions averaging 8 months ($51k) ≈
**$111k cash**. Year two, if Launches keep landing at 8–10 a year and Run compounds: 30 × $799 × 12 ≈ **$288k ARR** plus
launch fees. That is a real business at 1–3 people; it is not a venture outcome, and it does not need to be.

**Why not $39/mo.** At $39 you need ~500 paying accounts for $250k, with self-serve support and Sharetribe at the same
price with fifteen years of brand. At $7,500 + $799 you need ~30 customers. Same revenue, 1/15th of the support surface,
and every customer is a reference for the next vertical.

---

## 6. Which vertical first

Scored on what the substrate already does (fit), whether the buyer has money, how bad the incumbent is, and how fast a
demo can exist.

| Vertical | Substrate fit | Buyer money | Incumbent gap | Demo speed | Verdict |
|---|---|---|---|---|---|
| **Paid directory + operator admin** (associations, trade bodies, local media, niche communities) | **~85%** — documents/CMS, auth, permissions, admin, agents, and commerce for **one-time/annual paid listings** (checkout, orders, refunds, inventory). Recurring member dues are **not** built (no subscription billing in the commerce vertical) | High: listing fees, sponsorship and dues already exist | No cheap incumbent owns "directory + paid listings + admin" | **~1 week** | **Do first** |
| **Membership / paid community** | ~85% | Medium | Mighty Networks, Teachable, Thinkific at $39–499 | 1–2 weeks | Second; lower ceiling |
| **Rentals / marketplace** | ~70% (needs booking calendar) | Medium | Sharetribe at $199–259, 15 years | 2–3 weeks | Third; price pressure |
| **Clinic / doctor appointments** (your example) | ~55% — machines and schedules exist, but there is **no availability/calendar engine**, no reminders, no no-show logic | High (clinic networks), low (single clinic: practice software in the ~$50–$150/mo class, not re-verified today) | Strong: incumbents are cheap for one clinic, hated at network level | **3–4 weeks** | Second wave — sell to a *network*, never a solo doctor |
| **Vertical storefront / Shopify-for-X** | ~80% | Medium | The layer is being absorbed by AI channels (§3) | 1 week | **Avoid as the wedge**; sell it only inside another vertical |

**Why the directory first, in one line:** it is the only one where almost the entire product already exists in this repo
— content, members, roles, **annual paid listings through commerce**, an admin per tenant, and a site per client — so it
can be demonstrated as a *running business* next week, and it is the vertical where "I already have the audience" is the
norm rather than the exception. Sell **annual listing fees** (one payment, works today), not recurring dues (needs
Stripe subscriptions, not built — do not promise it in the demo).

**On the doctor example specifically:** it is a good demo and a bad first product. A single clinic pays very little for
practice software (the ~$50–$150/mo class; not re-verified today); you cannot sell them a platform. A **clinic network
or a specialist association** (say 20–80 practitioners) can pay $7,500 + $799 because they want their own booking brand
and their own patient data. The missing piece is a calendar engine — 2–3 weeks — which is worth doing once the directory
has proven the sales motion, not before.

---

## 7. The 14-day test (this is the whole point)

**Days 1–5.** Build *one* demo: a paid directory + member portal for a real niche you can name — e.g. a regional
trades association, a local food-and-drink guide, a therapy/coaching network. Real-ish data, own domain, working
signup, paid listing checkout, an admin the operator can use. Not a slide deck.

**Days 6–12.** Twenty conversations with people who already run something in that niche (association directors, local
media owners, clinic managers, franchisee groups). The pitch is one sentence: *"You already have the audience. We put
the directory, memberships and payments on your domain in two weeks — $7,500 and $799 a month."* Then show the demo and
stop talking.

**Days 13–14.** Decide on numbers written before the first call:

- **≥5 of 20** ask "how much / when can we start" → the pitch works; sell three.
- **≥2 of 20** name a current cost (a developer quote, a WordPress plug-in stack, a listings vendor) → the comparison is
  real; reuse their number in the next twenty calls.
- **1 signed Launch** at $7,500 → stop testing, ship the vertical, repeat.
- **0 signed and <5 interested** → the product is not the problem, the vertical is; switch vertical before touching code.

**The one question that decides everything:** *"Who are your first 50 members/customers, and where do they come from
today?"* Record the answer. If they cannot answer it, they are not a buyer, however excited they are about the demo.

---

## 8. What has to exist for this to work

1. **Custom domains + TLS per tenant.** Every one of these buyers launches on their own domain; today tenancy resolves
   from the subdomain label only (`packages/workers/src/resolve-slug.ts`). This gates every SKU above.
2. **Self-serve signup → tenant → domain → publish**, under an hour. The demo sells; the onboarding must not need us.
3. **Card billing** (Stripe) at $799/$999/$2,500 plus the one-time Launch fee — the buyer is a business owner, not
   procurement. **Recurring billing for the tenant's own members** is a separate, later item: the commerce vertical has
   one-time checkout, orders, refunds and inventory, but no subscription billing.
4. **One vertical package** following the pattern commerce already proves: capabilities + machine guards + projections +
   activity types (`packages/verticals/src/commerce/` — checkout, orders, refunds, inventory). A new vertical is a
   package, not a fork.
5. **Demo data and three live demo businesses** — the demo *is* the sales asset, and it must survive being clicked by a
   stranger.

**Not needed for this:** verifier, SOC 2, AWS/Azure marketplace listings, enterprise security packets, the agency
motion, "attestation" in any copy.

---

## 9. What would make this wrong

- **If operators say "we'd just use our existing site / Squarespace"**, the portal is not the pain — then sell only the
  transaction layer (bookings, paid listings) inside a vertical that already has traffic.
- **If 20 conversations produce zero $7,500 launches**, the price is above the value; test $2,500 before changing the
  product.
- **If the demo takes more than two weeks**, the substrate is less reusable than this document assumes — and that is the
  most important thing to learn early, because it invalidates the whole "time" pitch.
- **If the first three customers all ask for custom features they will not pay for**, the vertical is too broad; narrow
  until the demo needs no changes to sell.

---

## 10. What carries over from the earlier analysis

Three things, and only three:

- **Custom domains + TLS** was the top blocker in the enterprise analysis and is the top blocker here. Same work, bigger
  market.
- **The commerce vertical is the template** for every future vertical: capabilities, machine guards, projections,
  activity types. That pattern is the actual moat, not any single feature.
- **Attestation is internal release engineering and stays there.** It is how we release this platform properly — not a
  feature, not a differentiator, not something a customer is ever shown ([D6](DECISIONS-AND-SCOPE.md)). Nothing in this
  document depends on it.

---

## 11. Evidence register

- **Read 2026-11-21** (direct fetches; web search discovery was down all day, HTTP 429): Sharetribe pricing and
  vibe-code post, Teachable, Thinkific investor page, Fresha, Jobber, Calendly, ShipFast, supastarter, MakerKit,
  CodeCanyon, TechCrunch categories (×5), Crunchbase News, YC RFS, CB Insights research hub, Indie Hackers.
- **Built up in:** [W1 funding landscape](research/W1-funding-landscape-2026.md) · [W2 business-in-a-box market](research/W2-business-in-a-box-market.md)
- **Code-checked in this repo:** domains list (22), commerce capabilities (`commerce.checkout`, `orders.*`, `inventory.*`),
  tenant provisioning, machines engine, flow-tenancy resolution in `packages/workers/src/resolve-slug.ts`.
- **Not verified:** churn/NRR for any vendor in §2; whether "launch in a week" wins deals (no buyer-side evidence either
  way); conversion from clone-content to paid plan; whether the vertical in §6 has 20 reachable buyers in your network —
  that is what §7 measures.
