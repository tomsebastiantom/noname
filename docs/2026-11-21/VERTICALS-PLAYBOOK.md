# Verticals playbook — Stan as vertical #1, and the rule for #2, #3, #4

**Date:** 2026-11-21 · **The model, in the owner's terms:** we took the core things out of every site and implemented them
properly, so a domain-specific vertical can be built easily, cheaply and securely — and we can do many of those copies
cheaply. **Question this answers:** what does "model Stan" actually mean, and which verticals come next?

---

## 1. The claim, sharpened

Stan built **one** vertical as a company: a creator store, one codebase, one ops team, one market. That is the normal
shape of a vertical SaaS — and it is why the market looks the way it does: every creator runs **five disconnected apps**
(site, store, email, funnels, community), and every vertical needs **its own company** to build and operate the same
undifferentiated 80%.

We are not claiming better code inside Stan. We are claiming something different: **the 80% can be built once, operated
to a standard a creator SaaS never reaches, and then re-used.** A vertical then becomes a thin package — pages, a
workflow, a few capabilities — not a new company.

**The pitch that follows:** *"Every creator tool is a separate product with its own stack. We run one properly-operated
core, and each vertical is a thin layer on top of it — so the second vertical costs a fraction of the first, and both are
operated like a company ten times their size."*

That is the thing to sell to a buyer, and the thing to prove internally.

---

## 2. "Properly" — what the core gives a vertical that a creator SaaS does not

This is the differentiator the owner described (observability, on-call, security). Made concrete against this repo:

| Capability a Fortune-500 shop has | What exists here | Why a vertical inherits it for free |
|---|---|---|
| Traces and latency visibility | OpenTelemetry + Jaeger in the stack | Every new vertical is instrumented the day it exists |
| Behavioural analytics | ClickHouse event pipeline + analytics domain | No "add analytics later" for vertical #2 |
| Audit and history | append-only evidence records, actor/activity links | "Who changed what" is free |
| Release safety | release records, per-tenant pointers, rollback, migration policy | A vertical ships through the same gate |
| Tenant isolation | one tenant per customer, provisioning lifecycle, offboarding | A marketplace or a store network is a tenant operation, not a fork |
| Permissions | server-side capability projection per session | Client/creator/admin roles are already modelled |
| Secrets | Vault with per-org paths | Payments and integrations keep working across verticals |
| Security review surface | auth at the edge, HMAC origin trust, idempotency, rate limits | The same surface is audited once, not per vertical |
| Backups / restore | *not yet — D2 order of work* | The one "properly" claim we cannot make today |

**The honest line for a buyer:** everything above is what makes a vertical cheap *the second time*. For the first
vertical it is invisible; for the tenth it is the entire advantage.

---

## 3. Vertical #1: a creator store, Stan-shaped

**What Stan sells** (read from their site, 2026-11-21): one store page per creator, digital products, 1-tap checkout,
**0% transaction fees**, upsells, audience/email, analytics, app integrations, "no more paying for 5+ apps". Creators at
100K–2.8M followers.

**The minimum viable vertical #1 — every row must be true before it is sellable:**

| Feature | Backed by today | Gap to close |
|---|---|---|
| Store page composed by the creator, no code | documents/CMS + layouts + editor + collab editing | — |
| Digital products, variants, order bumps | commerce: checkout, orders, refunds, inventory | digital entitlements/download delivery |
| 1-tap checkout | Stripe checkout adapter + provider webhooks (verified in `verticals/commerce`) | — |
| **0% platform fees** | — | **Stripe Connect / payouts to the creator** is not built; without it "0% fees" is not a promise we can keep |
| Audience capture (email) | notifications + integrations | marketing email/list product |
| Segmentation by traffic source | flags + audiences + experiences | — |
| Analytics for the creator | ClickHouse + analytics domain | creator-facing dashboard |
| Content generation for the page | ai-generation + agent domains | prompt pack per vertical |
| Mobile app | json-render + React Native is plausible | later; Pro-tier retention feature |

**So the real gap list for vertical #1 is three things: payouts, digital delivery, marketing email.** Everything else is
composition. That is a weeks-scale vertical, not a months-scale one — which is exactly the claim being tested.

---

## 4. The rule for vertical #2 onward: **catalog-shaped, not calendar-shaped**

The core today is a **catalog + checkout + CMS + permissions** machine. That fits verticals whose object is *a thing
someone buys or lists*. It does not fit verticals whose object is *a slot in time* — that needs an availability/calendar
engine which does not exist yet.

| Candidate vertical | Domain work on top of the core | Buyer money | Reachable | Verdict |
|---|---|---|---|---|
| **Creator store** (Stan shape) | store page, digital delivery, payouts | medium (creator businesses $79–149, agencies $299–999) | creator agencies | **#1 — the one being modelled** |
| **Paid directory / listings** (associations, local media, niche communities) | listings + annual listing fees | high (dues/sponsorship exist) | trade bodies, media | **#2 — thinnest domain, already ~85% there** |
| **Classifieds / real-estate listings** | listing schema, inquiry flow | medium | local brokers, portals | **#3** — catalog-shaped, weak incumbents locally |
| **Event ticketing** | dates, capacity, check-in | medium | venues, organisers | #4 — calendar-adjacent, but simple capacity model |
| Membership / community | recurring billing (absent), access groups | medium | coaches, associations | #5 — needs subscriptions first |
| Clinic booking | availability, reminders, no-show | high (networks) | clinic networks | later — needs a calendar engine |
| Rentals / marketplace | calendar + payouts + two-sided trust | medium | niche operators | later — hardest of the set |
| Restaurant ordering | menu, pickup slots, dispatch | low-medium | restaurants | avoid — brutal competition, thin margin |

**The rule, stated once:** *pick verticals where the domain object is a catalog item, not a time slot.* Every catalog-shaped
vertical reuses the same primitives (documents, commerce, permissions, records) and therefore gets cheaper each time;
every calendar-shaped one adds a new engine and does not.

---

## 5. What "cheap copies" means in numbers (the thing to measure)

For each vertical, record four numbers — these are the evidence for the entire thesis:

1. **Days** from decision to a live demo a stranger can use.
2. **New code outside the vertical package** (should trend to zero).
3. **Platform changes required** (each one is a debt note: either it belongs in the core or the vertical was wrong).
4. **What had to be hard-coded** (the honest measure of "domain-specific things can be built easily").

**Targets:** vertical #1 ≤ 10 working days; vertical #2 ≤ 5 days with **zero** platform changes. Miss #2's target and
"any domain" is a story — the factory is one vertical plus ambition.

---

## 6. Where the money is for vertical #1

Same conclusion as [CREATOR-MARKET](CREATOR-MARKET.md), and it does not change because we can build it cheaply:

- **$79–149/mo to creator businesses** (coaches, course sellers, newsletter operators at $10k–100k/mo revenue): 170–315
  customers for $300k ARR.
- **$299–999/mo to creator agencies/managers** (10–100 creators): 25–85 customers — and one sale carries many stores.
- **Not $9–29 to small creators** — 850–2,700 customers and a churn treadmill.

**What to prove in the first 14 days:** three creator-agency conversations, one paid launch at $7,500, one store live on
the creator's own domain. If the agencies will not pay, the vertical is a demo, not a business — and the next vertical
should be the directory, which has the shortest path to a paying operator.

---

## 7. The one risk that matters for this model

**Operational leverage cuts both ways.** A shared core means one incident affects every vertical, one bad migration
touches every customer, and the "properly operated" claim is only true if backups, on-call and rollback actually exist
(for this repo: rollback exists, backups do not yet). The reason to build verticals on one core is that you can afford to
do those things *once*; the reason it is fragile is that you must.

That is the trade the owner is proposing, and it is the right trade — provided the operational work is treated as part of
the product, not as an afterthought to it.
