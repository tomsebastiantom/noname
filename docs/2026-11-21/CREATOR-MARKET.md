# The creator market — what's real, what's already priced, and where the money actually is

**Date:** 2026-11-21 · **Question:** can the platform be a buildable competitor to creator-website/experimentation products,
and does that market make money? · **Follows:** [VALUE-AND-MONEY.md](VALUE-AND-MONEY.md) (a factory sells the removal of
a cost), [D6/D7](DECISIONS-AND-SCOPE.md).

---

## 0. The short answer

**Buildable: yes. Profitable at "small creators": no.** The product you described — own site, editor board, landing page,
experimentation with segmentation, content generation, later a branded mobile app — is a real bundle. But two hard
constraints decide whether it makes money, and neither is about buildability:

1. **Experimentation needs traffic.** A/B testing at creator traffic levels produces noise, not lift. The useful part at
   low traffic is **segmentation and routing** (different offer per source/segment), which needs no statistics.
2. **Creator ARPU is low and churn is high.** The market's price anchors are **$9–39/mo** for presence/link products and
   **$143–399/mo** for a full course business. The money is at the top of the market and in the agencies that manage
   creators — not in "small people".

That doesn't kill the idea. It picks the segment and the price.

---

## 1. What already exists, at what price (read 2026-11-21)

| Product | What it is | Price | Source |
|---|---|---|---|
| **Linktree** | Link-in-bio + selling + AI captions + scheduling + **link rules and routing**; "website replacement" pitch | **Free**; Starter $8.75–11.25; Pro $15–19; **Premium $33.50–39**; team Growth $61–76; Scale $249–312 | [linktr.ee/pricing](https://linktr.ee/pricing) |
| **Kajabi** | Courses, coaching, memberships, community, **website with custom domain**, funnels, checkout, email, AI "Cofounder", **branded mobile app on Pro** | **$143–179 Basic / $199–249 Growth / $399–499 Pro** (annual–monthly); 0% revenue share; $12B+ creator earnings since 2010 | [kajabi.com/pricing](https://kajabi.com/pricing) |
| Stan Store | Creator storefront + link-in-bio | reported ~$29/mo — **not re-verified today** | — |
| Beacons | Link-in-bio + store + AI tools | reported ~$10–20/mo — **not re-verified today** | — |
| Thinkific / Teachable | Course businesses | Thinkific $109–499/mo, ARPU $187/mo; Teachable $39/mo + 7.5% | [W2](research/W2-business-in-a-box-market.md) |

**Reading the ladder:** $9–39 buys presence and light selling; $143–499 buys the *business* (courses, community, email,
checkout, app). There is almost nothing in the **$49–129** band that gives a creator a real site *plus* real
segmentation *plus* a store *plus* AI. That band is the opening — if the buyer has revenue.

### 1b. Stan, specifically (the competitor named by the owner)

Read from [stan.store](https://stan.store) on 2026-11-21 (JS-rendered site; rendered via a reader proxy — the pricing
page itself 404s as a store route, so **their price is not verified**; a ~$29–49/mo figure circulates and should be
confirmed before it is used in any comparison).

| What Stan says it is | Evidence from their own page |
|---|---|
| "Your Creator Store" — a store page, not a website | "build your Store in just a few minutes"; showcase of creators at **100K–2.8M followers** |
| "**0% transaction fees, always**" | stated as the headline promise |
| "**Not just another link-in-bio**" | positions against Linktree directly |
| "**No more paying for 5+ different apps**" | same claim Kajabi makes, at a fraction of Kajabi's price |
| "1-Tap Checkout" | conversion is the product |
| "Integrates with your favourite apps" | integrations, not a platform |

**Where Stan is strong, and not worth attacking:** 0% fees, one-tap checkout and a creator-native brand. That is a
conversion product with a marketing flywheel, priced low; competing there is a price war against a company that already
has the creators.

**Where Stan is thin — the three angles a competitor can actually own:**

1. **It is a store page, not a site.** No real multi-page presence, no content surface, no SEO compound. A creator whose
   business is more than a checkout (program pages, lead magnets, articles, media kit) outgrows it.
2. **No experiments, no segmentation.** Stan optimises the checkout; it does not test offers or route different traffic
   sources to different pages. That is the one capability this platform already has built.
3. **No manager layer.** Stan is one store per creator; an agency running 30–100 creators has no multi-tenant console.
   Linktree sells team plans ($61–312) but only for link pages.

**The honest counterweight:** every angle above is a *feature* claim, and Stan's advantage is *conversion plus
distribution*. A competitor wins only if it is visibly better on one thing a creator already pays for — and at Stan's
price point, "better site + testing" has to beat "cheaper and faster to sell", not just exist.


---

## 2. The traffic problem (the one that decides the feature list)

"Experimentation like early Fortune 500 companies" is a promise that requires **volume per variant**. A creator with
2,000 visitors/month and a 3% conversion rate cannot distinguish a 10% lift from noise; the test will either run for a
year or lie. Two honest consequences:

- **Lead with segmentation, not testing.** Our flags/audiences/experiences stack can route by source (IG vs TikTok vs
  email), show a different offer per segment, and personalise the landing page — that works at *any* traffic level and
  is what Linktree's Premium "link rules and routing" already gestures at.
- **Sell testing as an upgrade for the ones who qualify** (say 20k+ visitors/mo or 1,000+ conversions/mo), where a
  sequential test can actually conclude. Otherwise you are selling a dashboard that will show "inconclusive" forever.

This is also the honest answer to "can we beat them": you can ship a better site and a better editor in weeks. You
cannot ship a better *statistical* result for a creator without traffic, and neither can they.

---

## 3. Where the money is — three price points, three different businesses

| Segment | Who | What they pay today | What you could charge | Customers for $300k ARR | Reality |
|---|---|---|---|---|---|
| **Small creators** (the one you named) | <$1k/mo revenue, no list | $0–19 (Linktree Pro, Beacons) | $9–29 | **850–2,700** | Volume treadmill: at 6%/mo churn you replace ~50–160 customers/month. Support per dollar is the worst in the market |
| **Creator businesses** | Coaches, course sellers, newsletter operators, **$10k–100k/mo revenue** | Kajabi $143–399, Thinkific $109–499 | **$79–149** | **170–315** | Real budget, real need for site + funnel + segmentation, will move if the product is better *and* migration is easy |
| **Creator agencies / managers** | Manage 10–100 creators, sell brand deals, run funnels | Tools + labour; no clean product | **$299–999/mo** per agency (multi-tenant, white-label) | **25–85** | Best fit for this platform: multi-tenant + permissions + per-creator sites is exactly what they need and nobody sells it (Linktree's team plans are $61–312 but they are link pages, not sites) |

**The ranking is the same as [VALUE-AND-MONEY](VALUE-AND-MONEY.md): distribution-holders first.** A creator agency with
40 clients is one sale, 40 sites, and they do the support. A small creator is one sale, one site, and a support ticket.

---

## 4. What we would actually be selling (and what's already in the repo)

| Claim to the buyer | What backs it today |
|---|---|
| "A real site, not a link page — your domain, your pages, your brand" | CMS + layouts as documents, editor, collab editing, tenant per creator — **blocked by: no custom domains/TLS yet** |
| "Different visitors see different offers" | flags + audiences + experiences (segmentation/personalisation) — real |
| "Sell from it" | commerce vertical: checkout, orders, refunds, inventory — real, but no subscriptions |
| "AI writes the page and the copy" | ai-generation + agent domains — real; content generation is commoditised, so it is a feature, not the wedge |
| "A branded app later" | json-render + React Native is plausible; Kajabi charges $399/mo for a branded app. Treat as a Pro-tier retention feature, not the reason to switch |

**What we'd be up against in a creator's head:** Linktree at $39 (already has routing and AI) or Kajabi at $143 (already
has the whole business). Our price has to sit between them *and* be obviously better at one thing. The one thing we can
be obviously better at: **a real site + segmentation + a store, at half of Kajabi, with no revenue share.**

---

## 5. The cheap test (before building anything)

Ten conversations, not ten features. Find ten **creator businesses** (coaches, course sellers, newsletter operators) or
three **creator agencies**, and ask:

1. What do you pay per month for site + funnels + email + checkout, all in? *(Kajabi's own pricing page says experts pay
   for five tools that don't talk to each other — test whether that is true for them.)*
2. What did you try to build yourself, and what stopped you?
3. How many visitors a month, and how many sales? *(This qualifies whether experimentation is sellable at all.)*
4. If your site, landing pages, segmentation and store were one thing at $99/mo, with your own domain and no revenue
   share, what would you move?
5. Would you pay $2,500 for us to migrate and launch it?

**Bars:** ≥3 of 10 describe paying **≥$100/mo** today; ≥2 can name a migration they want; **1 pays** for a launch.
If it's 0–1, the market is real but the buyer is the agency, not the creator.

---

## 6. What would make this a bad idea

- **Churn.** Creator tools churn hard when the creator's income dips; no vendor in this set publishes churn (see
  [W2](research/W2-business-in-a-box-market.md)), which is its own warning. Charge annually, and prefer agencies.
- **The "small people" version needs a viral funnel.** Linktree's 70M users came from a free product with a viral loop
  (every page carried the brand). Matching that is a consumer-growth company, not a factory.
- **Feature gravity.** Creators ask for courses, email, affiliates, community — the exact list Kajabi has spent a decade
  building. Every one of those is a real product; we would be re-building Kajabi with fewer people.
- **The Toronto competitor** (name it and it can be benchmarked properly). Whatever it is, its moat is likely
  distribution or a creator-facing brand, not the feature set — which is the same lesson as §3.

---

## 7. Verdict

- **As a product:** buildable in weeks for a real site + segmentation + store. The mobile app is a later, retention-only
  feature.
- **As a business:** not at $9–29 to small creators. Viable at **$79–149 to creator businesses** and better at
  **$299–999 to creator agencies** (multi-tenant, white-label, they bring 10–100 creators).
- **As evidence:** the price ladder is verified ($9–39 presence, $143–499 business); the traffic constraint is
  arithmetic, not opinion; the churn risk is unmeasured and should be assumed until a pilot proves otherwise.

**One-line answer to "can this be a buildable competitor":** yes — and that is the least interesting part. The question
that decides it is whether you sell to creators or to the people who manage them. Sell to the managers.

---

## 8. Sources

- [linktr.ee/pricing](https://linktr.ee/pricing) — read 2026-11-21 (70M+ creators claimed; Premium $33.50–39 with
  routing, AI, export).
- [kajabi.com/pricing](https://kajabi.com/pricing) — read 2026-11-21 ($143–399 annual tiers, branded app at Pro, 0%
  revenue share, $12B+ creator earnings claimed).
- [W2 — business-in-a-box market](research/W2-business-in-a-box-market.md) — Thinkific ARPU $187/mo, Teachable 7.5%,
  price cliffs, churn unmeasured.
- [VALUE-AND-MONEY.md](VALUE-AND-MONEY.md) — the value equation and M1–M4 mechanics.
