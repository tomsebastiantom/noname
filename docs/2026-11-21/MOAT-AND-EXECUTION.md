# The moat is operations and execution — not the code

**Date:** 2026-11-21 · **Owner's thesis, recorded:** everyone can prompt an app into existence; in production someone has to
watch it. We provide that, built on things proven for a long time — observability, access control, experimentation —
from day one. The platform is open source, and open source is not the moat. The moat is **execution: vertical after
vertical, fast, with things managed properly.**

*Correction recorded:* an earlier draft of the verticals note implied Stan "creates a lot of code per person". The owner
never said that. The sprawl is across the market — five apps per creator, a new company per vertical — not inside any
one vendor.

---

## 1. The claim, as three testable statements

| # | Claim | Status |
|---|---|---|
| 1 | Prompting produces a demo; **production is the bottleneck** | Well evidenced (§2) |
| 2 | The production layer can be **built once and inherited** by every vertical | True in this repo for most of it; three gaps (§3) |
| 3 | The moat is therefore **execution cadence + operations**, not code or licence | Structurally sound; unproven until measured (§5) |

If all three hold, the business is: **one operated core, verticals launched quickly, each one serviceable from day one** —
and the competitor is not another builder, it is the buyer's own "we'll just prompt it" decision.

---

## 2. Why "prompting" is not production — the evidence

- **The 160–260 hour proof.** Sharetribe set out to vibe-code a marketplace: 60+ hours to a first version, an estimated
  100–200 more before it could take real money, a checkout that let a $1 booking through, one bug "fixed" seven times
  ([Sharetribe, 2026-09-18](https://www.sharetribe.com/academy/can-you-vibe-code-a-marketplace/)).
- **The data layer is where generated apps break.** AI builders ship a UI and leave the database as an exercise: Lovable
  documents that there is **no automatic migration** between its built-in backend and your own Supabase project, and
  that **missing RLS policies are the most common way app data gets exposed** (reported from
  [lovable.dev/supabase-integration](https://lovable.dev/supabase-integration), snippet only — verify before quoting;
  see [X2](research/X2-record-economics.md)).
- **Exposure at scale.** Pass-1 research recorded **16,326 exposed Supabase databases** and, in a November 2026 study,
  **7,403 of 24,664** Supabase-backed sites with readable email tables ([X2](research/X2-record-economics.md);
  inherited/secondary — treat as directional).
- **The cost asymmetry.** Generation is $16–25/mo; a real build is $150k–$300k and 5–9 months. The gap between them is
  not code — it is auth, permissions, payments, records, deploy, monitoring, and someone on call.

**The sentence for a buyer:** *"Anything can be prompted. The question is who watches it at 3am, who can prove what
changed, and who stops one bad release from taking down the store."*

---

## 3. What "proven for a long time" means here — inherited vs missing

The point of the core is that a vertical inherits these on day one, instead of re-inventing them badly:

| Inherited today (verified in this repo) | Why a vertical needs it |
|---|---|
| OpenTelemetry traces + Jaeger | you can see a slow page or a failing checkout before a customer tweets it |
| ClickHouse event pipeline + analytics domain | behaviour data from the first visitor, not "add analytics later" |
| Server-side permission projection | creator / client / admin / staff roles that cannot be bypassed from the browser |
| Flags + audiences + experiences | experimentation and segmentation built in, not bolted on |
| Append-only evidence + audit | who changed what, when, and in which workflow |
| Release records, per-tenant pointers, rollback, migration policy | ship a change to one vertical without breaking another |
| Tenant lifecycle (provision → ready → offboard → purge) | a store network is a tenant operation, not a fork |
| Vault-backed secrets, edge auth, HMAC origin trust, idempotency | payments and integrations stay safe across verticals |

**The three things still missing to make the claim honest:** **backups + a performed restore** (D2 step 1), **payouts**
(Stripe Connect — required before any "0% fees" promise), and **marketing email / digital delivery** for the creator
vertical. Each is operational work, which is exactly the kind the thesis says is the differentiator.

---

## 4. Open source is not the moat — and the market proves it

| Open-source business | What is free | What people still pay for |
|---|---|---|
| Odoo | the platform, hundreds of apps | hosting, support, **implementation partners**; €282M revenue (2023) |
| Frappe / ERPNext | the whole ERP | hosting from **$5/site**; **200+ partners** take the implementation |
| Payload / Directus / Strapi | self-hosted core | cloud hosting, SSO, enterprise support |
| GitLab / Grafana | community edition | governance, SSO, SLA, managed service |

**Read it plainly:** an open licence buys **trust and distribution**, not revenue. It also removes a sales objection
("we can read the code") and a lock-in fear. But the moment the code is free, the only things left to sell are
**operation, support, SLA, and speed of execution** — which is precisely the thesis. Open source therefore *forces* the
right business model rather than weakening it.

---

## 5. What the moat actually is, stated so it can be measured

1. **The operating layer** — one place to watch, gate, roll back, permission and experiment across every vertical. Code
   is copied; an operating layer is not.
2. **The cadence** — how many verticals ship per quarter, and how fast each one gets cheaper. This is the only claim a
   competitor cannot copy overnight.
3. **The records the verticals produce** — orders, customers, history. That is what makes a customer stay
   ([X2](research/X2-record-economics.md): the record keeps a customer; it does not win one).
4. **Not the moat:** the code, the feature list, the model, the licence, the number of domains.

**The four numbers to report per vertical:** days to a live demo; new code outside the vertical package; platform changes
required; what had to be hard-coded. Plus two operating numbers: **incidents per vertical per month** and **time to
detect** (from the trace/alert pipeline).

---

## 6. Who pays for "production" — the buyer test

The claim only sells to someone who has felt the gap. Three buyers do:

1. **An operator with revenue on the line** — a store, a booking business, a creator business with customers. Downtime
   costs them money this week.
2. **An agency or manager cleaning up prompt-built apps** — they inherit the mess and need it watched; they will pay for
   a core that is monitored, permissioned and reversible.
3. **A business whose data or money is in the app** — payments, customer records, personal data. "Missing RLS" is not an
   abstraction to them.

If a prospect has never been burned and has no revenue at stake, they will prompt it themselves. Do not sell to them;
they are not the market yet.

---

## 7. What would prove this wrong

- **Vertical #2 costs what #1 cost** → the operating layer is not reusable; you have a bespoke shop with a nicer story.
- **The first three customers buy on price** → they are buying the build, not the operations; margin collapses to a dev
  agency's.
- **The first incident is one the core could not see** → the observability claim is decorative; fix the pipeline before
  selling it.
- **Nobody asks "who watches it?"** in ten sales conversations → the pain is theoretical in that segment; change segment,
  not pitch.

---

## 8. Read next

- [VERTICALS-PLAYBOOK.md](VERTICALS-PLAYBOOK.md) — Stan as vertical #1, the catalog-vs-calendar rule, the four numbers.
- [VALUE-AND-MONEY.md](VALUE-AND-MONEY.md) — what the factory sells and the four ways it charges.
- [X1](research/X1-any-domain-platform-precedents.md) / [X2](research/X2-record-economics.md) — platform mechanisms and
  record economics.
