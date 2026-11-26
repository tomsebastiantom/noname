# Where the money comes from — a software factory's value equation

**Date:** 2026-11-21 · **Question this answers:** if the platform can build any domain in days, *who pays, for what, and
why is that useful to them?* · **Follows:** [THESIS-ANY-DOMAIN.md](THESIS-ANY-DOMAIN.md) §5 (fork C proves fork B) and
[D6/D7](DECISIONS-AND-SCOPE.md).

---

## 0. The short answer

**A factory does not sell software. It sells the removal of a cost** — the 5–9 months and $150k–$300k a business spends
to get software that fits it, or the years it spends bending its business around software that doesn't. The money is
whatever share of that removed cost the buyer will pay, captured one of four ways: a **launch fee**, a **subscription**,
a **licence to the factory itself**, or a **cut of the transactions it enables**.

And there is one condition that decides whether any of it is real: **the buyer must already have demand.** A factory
removes the build constraint. It does not create customers, audiences or liquidity. That is the difference between
"useful" and "cool".

---

## 1. The value equation, with the numbers we actually have

| What a business does today | What it costs | What it gets |
|---|---|---|
| Custom build (agency/dev shop) | **$150k–$300k and 5–9 months** for something real; **$8k–$20k and 1–2 weeks** for a simple AI-supervised build ([Chrono, 2026-04-29](https://www.chronoinnovation.com/resources/saas-mvp-development/), vendor page, low confidence) | Fitted, but slow and expensive — or fast and a prototype |
| DIY with AI | **160–260 hours** (Sharetribe's own experiment: 60+ hours in, 100–200 more estimated before real money, a $1 booking checkout, one bug "fixed" seven times) ([Sharetribe, 2026-09-18](https://www.sharetribe.com/academy/can-you-vibe-code-a-marketplace/)) | A prototype that still needs auth, admin, payments, records, support |
| Buy vertical SaaS | **$199–$499/mo** typical (Sharetribe $199–259, Thinkific Start $109, Jobber up to $499, Fresha CA$30 + 20% of first-client spend) | Running, supported — and generic; the business bends to the tool |

**The gap is real and it is narrow:** between "$8–20k for a prototype" and "$150–300k for a fitted system" there is very
little that is *both fitted and running*. The factory's price zone is **$10k–$50k to stand it up, $500–$2,500/mo to run
it** — above the kits, far below the dev shop, and fitted where SaaS is generic.

**The value sentence, in the buyer's terms:** *"You get software shaped to your business, live in two weeks, for less
than the first month of a custom build."* That is useful. "We can build any domain" is not — nobody buys capability.

---

## 2. Why it is useful — to three different people

| Audience | Their problem today | What the factory gives them | Why they pay |
|---|---|---|---|
| **A business with customers** (clinic network, association, local media, rental fleet, franchisee group) | They run on spreadsheets, a generic SaaS that doesn't fit, or a website that does nothing | Their own system: site, admin, records, payments, workflow — on their domain | The week it launches it can earn; the alternative is a quote for $150k or another year of waiting |
| **A distribution-holder** (agency, franchisor, association manager, vertical SaaS founder with GTM) | They have 20–100 clients/brands and no way to give each one a fitted system profitably | A factory they can point at their own book of business | It turns their client list into product revenue without hiring engineers or running a build each time |
| **Us** | We have capability and no demand | Every build is also a template, and every template makes the next build cheaper | The margin is in the repetition, not the first build |

**The uncomfortable half:** for the first audience, "useful" is proven by one operator paying and going live. For the
second, it is proven by one partner paying a licence and bringing three of their clients. Until one of those happens, the
factory is useful only to us — which is exactly the place you said we're stuck.

---

## 3. The four ways a factory makes money

| Mechanism | What you charge | Unit economics (ours, not the market's) | What it demands | Verdict |
|---|---|---|---|---|
| **M1 — Build & run** one vertical for operators | **$7,500 launch + $799/mo** | 30 customers ≈ **$288k ARR** + $225k of launch fees over 3 years; support ≈ 0.5 FTE | You do the selling; one vertical at a time | **Proves the factory.** Not the end state — 30 sales is a sales job, not a factory |
| **M2 — Licence the factory** to distribution-holders (white-label, unlimited tenants) | **$2,500–$10,000/mo** per licensee | 6 licensees × $5k = **$360k ARR**, each bringing 20–100 businesses; they sell and support | Multi-tenant, template library, onboarding, a partner motion | **The natural monetisation of "any domain"** — and the only one that scales without a sales team (Odoo/Frappe shape) |
| **M3 — Own the transaction** (marketplace/booking take rate) | 5–10% of GMV, or per booking | Depends entirely on liquidity: 1,000 bookings/mo × $50 × 8% = **$4k/mo** | Supply, demand, trust, payments, ops — none of which the factory provides | **Only with a partner who already has both sides.** Otherwise it is a demand problem wearing a software costume |
| **M4 — Build to sell** (product pipeline) | Sell the vertical once it has MRR | A vertical at $10–30k MRR is an acquirable asset (small-SaaS multiples are low; treat 2–4× ARR as a planning assumption, **unverified**) | Running the vertical long enough to have retention data | **Real but slow**; turns you into a portfolio operator, not a factory |

**Ranking for 1–3 people with no distribution: M2 > M1 > M4 > M3.** M1 proves the capacity; M2 sells the capacity. M3
is the best business in the world and the worst first business, because it needs the one thing a factory cannot make.

---

## 4. The sequence that doesn't lie to you

1. **One vertical, one paying operator** (M1). Not a demo — money. Build in 10 days, charge $7,500, run it at $799.
2. **A second vertical, 10 days again, no new platform code.** Measure the delta (days, new code, platform changes,
   hard-coded bits). This is the only proof that "factory" is true rather than a word.
3. **Sell the factory to one distribution-holder** (M2) — the agency, franchisor or association manager who watched you
   do #1 and #2 and asked "can you do that for my clients?" Price the licence at $5k/mo and let them bring the demand.
4. Only then decide whether to run one vertical deeply (M1/M3) or licence many (M2).

**Do not build vertical #3 before #1 has paid.** That is the exact failure you just described: capability accumulating
faster than demand.

---

## 5. The one test that answers "is this useful to anyone?"

Pick **one** niche this week. Put the question to **three** businesses in it that already have customers:

> *"If I put a system on your domain — your content, your bookings/listings, your admin, your records — live in two
> weeks for $7,500 and $799 a month, would you do it this quarter?"*

- **3 yes (or 2 yes + 1 "how soon?")** → useful. Build it, take the money, then repeat in a second niche.
- **0–1 yes** → you are not missing a feature, you are missing a customer. Change niche, not product. Repeat until three
  people say yes; that *is* the search for product-market fit, done cheaply.

The number that matters is not verticals built, domains covered, or features shipped. It is **paying operators**, and
then **licensees**. Everything else is a story we tell ourselves.

---

## 6. What would prove this wrong

- Nobody in three niches says yes to $7,500 → the price or the buyer is wrong; test $2,500 before touching the platform.
- Every operator wants something different and unpaid → you are a bespoke dev shop; charge like one ($25k–$150k per
  project) and stop calling it a factory.
- A distribution-holder will not pay $5k/mo because they can hire one developer for less → the factory's margin is not
  big enough yet; the fix is templates and repetition, not discounts.
- The second vertical costs as much as the first → the "any domain" claim is false, and the honest business is one
  vertical, done deeply (M1/M4).

---

## 7. Evidence index

- [THESIS-ANY-DOMAIN.md](THESIS-ANY-DOMAIN.md) — why breadth is a production function, not a moat; the three forks.
- [PLATFORM-PLAY.md](PLATFORM-PLAY.md) — the $7,500 + $799 SKUs, the 14-day test, the year-one arithmetic.
- [W2 — business-in-a-box market](research/W2-business-in-a-box-market.md) — Sharetribe 160–260 hours, price cliffs
  ($39 entry / $199–259 live / $199–1,499 code kits).
- [X1 — any-domain precedents](research/X1-any-domain-platform-precedents.md) — Odoo/Frappe monetise per user/site
  through partners; Shopify monetises one record and a take rate.
- [X2 — record economics](research/X2-record-economics.md) — why the record keeps a customer but does not win one.
- Build-cost figure: [Chrono Innovation, 2026-04-29](https://www.chronoinnovation.com/resources/saas-mvp-development/) —
  a vendor's own price sheet; treat as directional, not a survey.
