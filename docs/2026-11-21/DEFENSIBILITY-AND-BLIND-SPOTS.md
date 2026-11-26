# Defensibility with an open codebase — and the markets nobody bothers to serve

**Date:** 2026-11-21 · **Two questions from the owner:** (1) if the code is open source, how do we stop someone copying
it? (2) which markets has nobody served yet?

> **Decision (2026-11-23) — the licence question is settled for now.** The core is **Apache-2.0**; every outside
> contribution is covered by a **CLA** so relicensing stays possible; the **operator layer stays closed**; the name is
> covered by a separate **trademark policy**. See [LICENSE](../../LICENSE), [CLA.md](../../CLA.md),
> [CONTRIBUTING.md](../../CONTRIBUTING.md), [TRADEMARK.md](../../TRADEMARK.md). The reasoning below still holds; the
> "BSL or AGPL, not MIT" recommendation is superseded — permissive was chosen deliberately, with the operator layer
> doing the commercial work and the CLA keeping the door open.

---

# Part A — "our code is open source" is not true yet, and that is the first decision

**Verified in this checkout:** there is **no `LICENSE` file**, and both the root `package.json` and
`packages/server/package.json` are marked **`"private": true`**. The README calls the project "open source", but no
licence grants anyone anything. Under copyright, that means **all rights reserved** — the safest position, and also the
one that makes "open source" a claim we cannot make in public.

So the question "how do we prevent copying" has a cheaper answer than expected: **you are not exposed yet. You are one
decision away from choosing how much to expose.**

## The four options, with what each actually prevents

| Option | Example | What it prevents | What it costs |
|---|---|---|---|
| **All rights reserved** (today) | — | everything, including adoption | no distribution, no contributors, no "open source" story |
| **Permissive core** (MIT/Apache) | GitLab CE, Odoo LGPL, Payload MIT | nothing — a competitor can host it tomorrow | maximum adoption; monetise only the enterprise layer |
| **AGPLv3 core** | Grafana, Cal.com | a competitor can host it **only if they publish their modifications** — deters closed SaaS clones | some enterprises refuse AGPL; you must publish your own changes too |
| **Source-available / BSL** | Directus (BSL 1.1, free under $5M revenue, converts to GPLv3 after four years), Sentry (FSL) | commercial hosting by a competitor until the change date; self-hosting for everyone else | not "open source" by OSI definition; some buyers object |

## What actually protects a business like this

1. **The licence is a speed bump, not a moat.** Anyone can re-implement; what they cannot copy quickly is the operating
   layer, the customer relationships, and the cadence. (See [MOAT-AND-EXECUTION.md](MOAT-AND-EXECUTION.md).)
2. **Open core with a hard line.** The pattern every durable open-core company uses: the *framework* is open; the
   *operator* layer is commercial. For us the line is natural — **multi-tenant provisioning at scale, billing and
   payouts, the operator console, SSO/SCIM, backups/DR, support and SLA** are what a competitor would need to run this as
   a business, and none of them are interesting to a self-hosting developer.
3. **Trademark, separately.** A licence grants copyright permissions, never the name. "Noname" (or whatever the brand
   becomes) can be protected regardless of the code licence.
4. **The record and the data.** Customer data, history and migration cost are switching costs that a fork does not
   remove.
5. **Speed.** A competitor forking today starts at your current state; a factory that ships a vertical a month is ahead
   of a fork by construction.

## Recommendation

> **Superseded 2026-11-23** — the project chose Apache-2.0 + CLA (see the decision banner at the top). The trade-off
> described here is still the correct framing: permissive licensing gives away the right to host a clone, and the
> protection has to come from the operator layer, the record, and speed.

- **Pick BSL or AGPL for the core, not MIT**, if the intent is to sell hosted/operated verticals. Permissive licensing
  maximises adoption and gives away the only thing a competitor needs.
- **Keep the operator layer closed from day one** — provisioning, billing/payouts, console, SSO, DR, SLA — and never let
  a vertical package depend on a closed feature the core cannot run without.
- **Write the LICENSE and fix the "open source" claim in the README in the same commit.** Right now the repo says one
  thing and the law says another.

---

# Part B — the markets nobody bothers to serve

## The rule: look *below* the venture threshold

A venture-backed competitor needs a market big enough to return a fund: roughly **$1B+ TAM**. That leaves an enormous
band of verticals with **$5M–$100M** of annual software spend that no company will ever be built for — too small for a
VC, too specialised for a horizontal platform, and too operational for an agency.

**A factory is the only structure that can serve that band profitably**, because the cost of vertical #7 is days, not a
company. That is the strategic answer to "nobody has seen this": they have seen it, and correctly decided it is too
small. For us it is not too small — it is the point.

## The screening checklist (a vertical must pass all six)

1. **Fragmented buyers** — hundreds to tens of thousands of independent operators, no dominant software.
2. **Money already moves** — dues, fees, orders, deposits. (Where money moves, records matter and budgets exist.)
3. **A spreadsheet or a phone call is the current system** — the strongest signal of an unserved market.
4. **Catalog-shaped** — the object is a listing, product, member or application, not a slot in time (we have no calendar
   engine yet).
5. **A reachable channel** — an association, federation, trade show or directory that talks to all of them at once.
6. **A reason to switch now** — a deadline, a price increase, or a system that broke.

## Candidates that pass on structure (counts to verify before any bet)

| Candidate | Why it is unserved | Fit to the core | Channel | Money |
|---|---|---|---|---|
| **Member associations & clubs** (dues, directory, events, renewals) | incumbents are dated and priced for staffed organisations; thousands of volunteer-run chapters | **very high** — members, listings, dues, documents, per-chapter sites | federations, chambers, umbrella bodies | $99–499/mo per chapter |
| **Self-managed HOAs / condo boards** | software is sold to property *managers*, not volunteer boards; the board runs on spreadsheets and email | high — dues, documents, requests, vendor records, per-building site | management companies, realtor networks | $99–399/mo |
| **Training providers / trade schools** | catalog + enrolment + certificates is exactly a catalog; incumbents are LMS-first and expensive | high — courses, enrolment, payments, records | accreditation bodies, sector associations | $199–999/mo |
| **B2B dealer / distributor portals** | SMB manufacturers take orders by email and Excel; ERP is too heavy | high — price lists, reorders, per-dealer login | trade associations, buying groups | $299–1,500/mo |
| **Equipment rental yards** | catalog + availability; incumbents are dated and US-centric | medium-high — needs a light availability model | rental associations | $199–799/mo |
| **Food hubs / CSAs / farm boxes** | subscriptions + pickups + producer listings; mostly spreadsheets and Google Forms | medium — needs recurring billing | farming associations, co-ops | $99–499/mo |
| **Youth sports clubs & leagues** | registrations + fees + schedules; incumbents are expensive per participant | medium — needs scheduling | sport federations | $99–499/mo |
| **Local media / niche publishers** | memberships + directories + events; ad revenue collapsed, no product team | high — members, listings, events | press associations | $199–999/mo |

**The three that fit this platform best are the first three**: associations, HOA boards and training providers. All are
catalog-shaped (members, buildings, courses), all move money, all are volunteer- or owner-run, and all are reachable
through a single federation or association. None of them has a modern, cheap, multilingual product — which matters
because a Canadian association needs French, and a European one needs three languages ([LOCALIZATION-MARKET](LOCALIZATION-MARKET.md)).

## How to find the real one in a week (no code)

1. **Pick two candidates** from the table. Read their association's public forum/Facebook group for a week: what do they
   complain about, and what do they say they pay for?
2. **Call the association itself**, not the members. Ask: *"What software do your members ask you about? What do they
   hate? Do you have a preferred-vendor list?"* An association with a vendor list is a channel; one without is a lead
   source.
3. **Ask three operators the money question:** *"What do you pay per year for this today, and what would you pay to have
   it done properly?"*
4. **Pass bar:** two of three name a current cost **≥ $1,200/yr**, and one will prepay a **$2,500 pilot**.

---

## What I would do this week

1. **Write the LICENSE** (BSL or AGPL) and correct the README claim — one afternoon, removes a real legal exposure.
2. **Decide the open-core line** in writing: what is open, what is commercial, and why a fork cannot run a business
   without the closed half.
3. **Pick one blind-spot candidate** and run the three-call test above before building anything.

## Read next

- [MOAT-AND-EXECUTION.md](MOAT-AND-EXECUTION.md) — why the operating layer, not the code, is the moat.
- [VERTICALS-PLAYBOOK.md](VERTICALS-PLAYBOOK.md) — catalog-vs-calendar rule and the four numbers per vertical.
- [LOCALIZATION-MARKET.md](LOCALIZATION-MARKET.md) — the per-market multiplier and the Bill 96 trigger.
