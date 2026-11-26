# Market Entry Analysis — What We Sell, To Whom, And How

**Status:** research complete (pass 1) — recommendation is conditional and has **no buyer evidence yet**
**Date:** 2026-11-20
**Question:** given everything already built in this repository, what is a defensible *market entry* — a buyer, a
wedge, a motion and a price — rather than a feature list?
**Evidence:** 7 research tracks + 3 synthesis passes, ~2,400 lines, every claim sourced in [`research/`](research/).
**The uncomfortable headline:** all of that evidence is about *competitors*. Not one row is about a buyer. Demand is
still an assumption, and this document says exactly how to kill it in four weeks.

---

## 1. The answer, in one page

**Do not enter as "an agent builds your app".** That market is closed to us: generation is free or near-free
(Base44 sells unlimited full-stack apps from **$16/mo**), the UI-as-JSON format we built became a public standard
(**A2UI 1.0 stable 2026-11-11**, Apache 2.0, six renderers, free), and the leaders have raised more than the entire
addressable revenue of the category (Lovable **$13.3B**, Replit **$9B**, Vercel **$9.3B**). Competing there is a
feature comparison we lose by default.

**Enter as the operator's control plane for a fleet of delivered sites** — one that can show a client, an auditor or
a franchisor *what was released, who approved it, and what it contains*, across many isolated tenants, with the
client's own admin on the other side.

- **Buyer:** the delivery/ops partner at a studio running 20–200 client sites, or the platform owner at a multi-brand
  / franchise operator. The person who carries the liability and currently answers the questionnaire with a
  spreadsheet.
- **Wedge:** provision a *tenant* (isolated data, own domain, own admin) → project permissions per session
  server-side → release through a gate that refuses an unverified build → produce an **exportable, integrity-bound
  record** the operator can hand to their client.
- **Price:** platform fee **$799/mo** + **$39/tenant/mo**, 20–25% published partner discount. Never $99 — the market's
  price ladder is bimodal ($15–25/site retail, $999–2,500/tenant platform) and $99 sits in the empty middle.
- **Motion:** channel-first (agency), not self-serve. Median free-to-paid is **8%**, so self-serve cannot produce ten
  platform customers in a quarter; ten agency conversations can.
- **Category language:** never "AI website builder" (invites a $25 comparison), never "AI app builder" (invites $0),
  never "AI governance" (Vanta owns it). Safe sentence: *"Forty isolated client sites, one release gate, one audit
  trail their IT will accept."*

**And the condition:** this is only a market entry if three things are true within four weeks —
deliverability (one real client domain live with an observed rollback), demand (≥3 of 10 agencies produce a real
client questionnaire **and** name a lost deal), and substitution (a 5-day Vercel spike reproduces <40% of the
surface). If any is red, the honest move is to stop calling this a market entry, publish the spec layer as OSS for
distribution, and keep the codebase as an excellent internal platform.

**Hedge (the survivor of the red team):** sell the same record to a **vertical SaaS / OEM buyer with a compliance
obligation it cannot delegate** — a buyer who must ship evidence to a regulator or an enterprise client, and who
therefore cannot satisfy the requirement with "we used Lovable". One buyer, one signer, no end-user support, and an
alternative that costs their own engineers 4–8 weeks.

> **Open decision that changes everything below (§6.4):** *which deployment model do we sell?* Hosted multi-tenant,
> managed single-tenant inside the customer's account, or software they run in their own cluster. This repo ships the
> third (kustomize), and under it Vercel is **not** a competitor — the competitors are free OSS and the buyer's own
> platform team. The recommendation in §6, and the $799 + $39/tenant price, assume a subscription model and need to be
> re-confirmed against the model chosen.

---

## 2. What we actually have (verified in code, 2026-11-20)

Docs are claims; code is truth. Checked in the checkout rather than inherited from docs.

| Capability | State | Evidence |
|---|---|---|
| Server domains | **22**, not the 17 the README claims | `packages/server/src/domains/` |
| Tenant lifecycle (create → ready → offboard → delete → purge) | implemented, verified live, refuses out-of-order | [TENANT-PROVISIONING-RFC](../2026-11-12/TENANT-PROVISIONING-RFC.md) |
| Permission projection per session, server-side, with `no_access` fallback | implemented locally, 11/11 browser checks | [PERMISSION-PROJECTION-RFC](../2026-11-16/PERMISSION-PROJECTION-RFC.md) |
| Release control (records, per-tenant pointers, channels/rings, migration policy, rollback) | **real code with tests** | `domains/release/` |
| Eval gate + three-valued verdict (`pass`/`block`/`unverified`/`missing`), rollout refuses blocked tenants | implemented 2026-11-12 | [GATE-VERDICT](../2026-11-12/GATE-VERDICT.md) |
| Platform audit + NDJSON export | implemented 2026-11-12 | [PLATFORM-AUDIT](../2026-11-12/PLATFORM-AUDIT.md) |
| **Release attestation record** | **BUILT 2026-11-20** — `domains/attestation`: in-toto/SLSA build + approval statements, DSSE signing via Vault, per-org hash chain (advisory-lock sequencing), JSONL export, `GET /api/releases/:id/record`; wired in `bootstrap.ts`; 45 tests pass | `packages/server/src/domains/attestation/`, [INTEGRITY-RECORD-DESIGN](INTEGRITY-RECORD-DESIGN.md), [RFC-RELEASE-RECORD-VERIFIER](RFC-RELEASE-RECORD-VERIFIER.md) |
| **Independent verifier tool** | **NOT BUILT** — the verifier is specified in the RFC; no CLI/script implements it, so a third party cannot yet check a bundle without our code | [RFC-RELEASE-RECORD-VERIFIER](RFC-RELEASE-RECORD-VERIFIER.md) |
| `integrityHash` (evidence column) | **Legacy / superseded** — still a column nothing writes; the attestation record uses `payload_digest` + chain instead | `domains/evidence/schema.ts:29` |
| **Billing / metering / subscription** | **NOT BUILT** — no billing domain exists | domain list |
| Production deploy (custom domains, SSL, real webhooks) | open P0 items | [roadmap P0](../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md) |
| Commerce, collab editor, analytics/personalization | implemented for current scope — **not** the entry (see §6) | roadmap |

**Correction (2026-11-21, after re-checking the checkout):** the first version of this section said the integrity record was
unbuilt. That was accurate when written and is **now false** — `domains/attestation` landed on 2026-11-20 with the whole
chain of custody (build statement, approval statement bound to the build digest, DSSE signature, per-org hash chain,
export bundle, tenant-scoped endpoint) and 45 passing tests. The moat claim and the code are no longer anti-correlated.

**What is still missing is the verifier.** The RFC specifies how a third party checks a bundle out-of-band; nothing
implements it. Until that exists, a record can be *produced* but not independently *checked*, which is exactly the
distinction an auditor will press on. That is now the first build item, not the record itself.

---

## 3. The market we are actually entering

### 3.1 Where the money went (dated)

| Company | Round / outcome | Valuation | Date | Source |
|---|---|---|---|---|
| Lovable | $400M Series C | **$13.3B** | 2026-08-12 | [lovable.dev/blog/series-c](https://lovable.dev/blog/series-c) |
| Replit | $400M | **$9B** | 2026-03 | [replit.com/news](https://replit.com/news/funding-announcement) |
| Vercel | $300M | **$9.3B** | 2026 | T2 |
| Bolt / StackBlitz | $105.5M | ~$700M | 2025-01, flat since | T2 |
| Contentful | acquired by Salesforce | **$1.0–1.5B** (was $3B in 2021, ~−50%) | closed ~2026-09 | T2 |
| Statsig | acquired by OpenAI | **$1.1B** | 2025-09 | T2 |
| Braintrust | $80M | $800M | 2026-02 | T2 |
| Vanta | — | $4.15B (~14x ARR) | — | T2 |

**Read it this way:** capital concentrated in *generation* at 33–66x revenue, and the *control plane* is where
companies get bought at 12–18x (OpenAI bought Statsig rather than building it). The content layer was re-priced
downward (Contentful at half its 2021 mark), so "CMS with AI" inherits a deflating multiple.

### 3.2 What every builder now sells — and what none of them sells

Across 18 vendors read from their own pricing pages (T1):

- Full-stack is table stakes: hosted app, auth, database, custom domain, from **$16–30/mo**.
- Governance is a **tier upsell, not a SKU**: SSO/SCIM, audit logs, publish approval, data residency cluster at the
  top tier, behind a sales call (Lovable Enterprise, Base44 Enterprise, Retool Business, Webflow Team at
  **$2,500/mo**).
- **Nobody sells per-tenant delivery**: every plan meters workspaces/apps/sites/seats. Bubble "sub apps" ($349/mo)
  and Base44 "unlimited apps" copy a project; they do not instantiate a tenant with isolated data, a pinned release
  and a per-tenant audit trail.
- **Verification-before-publish exists in exactly one sourced place** (Glide Enterprise). Retool/Appsmith/Budibase
  give engineers Git and CI, not a spec-fidelity gate on generated UI.
- **Non-technical editing is a design-tool feature, not an AI-builder feature**: Framer charges **$10** for a
  content-editor seat while Lovable charges build credits per message. The signer is never the editor.

### 3.3 The price ladder has a hole in the middle

| Rung | Verified price | Who sells it |
|---|---|---|
| A professional site | **$15–25/mo** (~$180–300/site/yr) | Webflow, Squarespace, Framer |
| An editor seat | **$39/mo** | Webflow, Framer ($10) |
| A platform / tenant boundary | **$999–2,500/mo** | Sanity ($999/dataset), Webflow Team ($2,500) |
| Our old `$99` | — | **no buyer** (4× a site, 1/10th a platform) |

An agency running 20 client sites on Webflow spends roughly **$4–6.4k/yr** all-in. That number governs everything:
a $799/mo platform is a real increase, and it must buy something the agency cannot get for $35/mo — which is why the
product is the *record and the refusal*, not the site.

### 3.4 The channel that we would recruit is deflating

Bubble cut staff 2026-11-17; Microsoft retires Power Apps App Builder 2026-11-30; no-code and commerce show zero new
priced rounds in the window; the average Shopify partner earns ≈$13k/yr. A shrinking-tooling-budget channel is a poor
multiplier for a $799/mo line — one more reason the wedge must attach to the *client's* budget (handover, compliance,
client admin), not the agency's tooling budget.

---

## 4. Why the obvious idea is not the entry

The idea on the table — *give an agent a screen, let the user build on our defaults, per customer* — is correct as a
product direction and wrong as a market entry. Four hard facts:

1. **Generation is free.** Base44: unlimited full-stack apps from $16/mo. Shopify: prompt-to-store inside $39/mo,
   and an agent can build a store *before signup*. Thesys: **$0.001–0.002 per generated UI call**. json-render: 41
   components, data binding, code export, free.
2. **The format is a public standard.** A2UI 1.0 went stable 2026-11-11 (Apache 2.0, six platform renderers); MCP
   Apps is co-authored by OpenAI and Anthropic; OpenAI demoted its own proprietary UI path to a compatibility alias.
   A proprietary layout JSON is not a moat; it is an implementation detail of a commodity.
3. **The incumbents already ship our "governance" story as a tier.** Lovable ships auto-scan that blocks publish,
   separate edit/approve/publish permissions, attributed publish events, audit logs, SCIM, AIUC-1 certification, and a
   trust center per published app — at a $50/mo tier. Lovable's Series C names our wedge as its use of funds:
   *"keep strengthening security, reliability, permissions, and governance."*
4. **The substrate is a hosting feature.** Vercel for Platforms documents per-tenant isolated projects and
   provisioning via SDK; Vercel Rolling Releases ships stage approval (`approve-stage`) and instant rollback on Pro;
   Cloudflare Workers ships gradual deployments, version affinity and per-version attribution free (page updated
   2026-11-12).

**What survives all four:** the fleet-scoped intent — one release decision, N tenant pointers, named approver,
exportable evidence — plus per-tenant data isolation and permission projection. Real, verified absent, and it is a
*thin policy layer over two vendors' deployment APIs*. That is the whole business, and it is why the price must be
platform-shaped and the buyer must be an operator.

**Keep the agent-screen idea** — as the acquisition and expansion surface inside the chosen entry (a tenant's
non-technical admin composes a page with an agent, inside permissions and gated releases). It is not the pitch.

---

## 5. Candidate longlist (17 scored — full detail in [S1](research/S1-candidate-entries.md))

| # | Candidate | Score /25 | Grade | Tier |
|---|---|---:|---|---|
| C1 | Agency / multi-client studio per-tenant platform | 20 | B | **NOW** |
| C3 | Release record for own-stack operators | 19 | B+ | **NOW** (hedge) |
| C4 | White-label client handover for studios | 19 | B | **NOW** (inside C1) |
| C2 | Franchisor / brand-portfolio tenants | 15 | B− | NEXT |
| C5 | Spec/tenant layer as OEM to SaaS vendors | 14 | B− | NEXT |
| C6 | Compliance at SMB price | 15 | B | LATER (no billing) |
| C7 | Governance across heterogeneous fleets | 14 | C | LATER |
| C8 | Regulated provable human-in-the-loop | 14 | B− | LATER (SOC 2) |
| C10 | Vertical SaaS kit | 12 | C | LATER |
| C11 | Multi-market / localisation delivery | 15 | C | LATER |
| C12 | Content-ops CMS replacement | 14 | B− | LATER |
| C13 | Agent-as-collab-peer for content teams | 15 | C | **NO as entry** (bundle it) |
| C14 | Orphaned-platform migration | 12 | C | LATER (lead-gen only) |
| C17 | Release plane white-labelled to builders | 13 | C | LATER / exit hypothesis |
| C9 | Commerce ops for agent-built storefronts | 10 | C | **NO** |
| C15 | Verified component catalogue marketplace | 12 | C | **NO** (OSS already free) |
| C16 | Per-visitor layout personalisation / CRO | 12 | C | **NO as entry** |

Scoring axes: defensibility, pain urgency, our right to win, time to first revenue, capital efficiency.
**The two best-evidenced candidates (C1, C3) are both horizontal infrastructure sold to operators — and both rest on
one unverified buyer behaviour:** that operators pay for per-tenant release control rather than accept their builder's
tier. Ten interviews settle it.

---

## 6. Recommendation

### 6.1 Primary entry — "operated fleet, provably released"

**Product:** a tenant fleet with a release record.
**Buyer:** studio delivery/ops partner (20–200 sites); secondarily multi-brand/franchise operator.
**Sold as:** the Operator tier — publish only that one for two quarters. (Four published tiers is a promise we cannot
keep: Network and Platform require residency, SIEM and SOC 2, which are programmes, not features.)
**Price:** $799/mo + $39/tenant/mo, published 20–25% partner discount, seats free, zero GMV take.
**Attach to:** the client handover and compliance line, not the agency's tooling line.

**Why us, in one sentence we can defend:** *every platform now generates software and none of them will accept
responsibility for what their output does inside a customer's own estate* — Lovable's own security page says it does
not clone repositories, access application code in customer environments, require internal CI/CD access, or deploy
agents into customer production. That gap is structural and permanent. Our job is to own the accountability layer for
an estate the builder will never see.

**What we may claim, precisely:** the record is real and exportable today. What we may **not** claim is that a third
party can *verify* it without our code — the verifier is specified, not built. And an unsigned deployment exports
honestly as `signed: false`; only a deployment with signing configured can claim signature-level assurance.

### 6.2 Hedge — OEM / vertical with a non-delegable obligation

Same record, sold to a vertical SaaS or franchise operator that must produce evidence to a regulator, an enterprise
customer or a franchisee. Higher ACV, slower cycle, one signer, no end-user support. Advance only on a reference from
the primary entry.

### 6.3 Explicitly not doing

- Positioning as an AI site/app builder, or publishing a $99 tier.
- Commerce operations, component marketplace, per-visitor CRO as market entries (all correctly killed by evidence).
- Leading with breadth (commerce + collab + analytics + eval in one demo). Every row has a cheaper specialist; breadth
  raises our audit surface and lowers depth per row.
- Selling "release rings" as the headline — the mechanics are Vercel-Pro and Cloudflare-free; rings are a feature.

### 6.4 Correction (2026-11-20, after owner review): the deployment model decides the competitor set

The first draft of this document analysed the **hosted multi-tenant SaaS** model — the model every builder in the
research sells — and therefore concluded that hosting "collides head-on with Vercel and Cloudflare". **That conclusion
does not apply to what this repository actually ships.** `deploy/` is **kustomize** (base + local overlay: postgres,
clickhouse, dragonfly, s3, zitadel/keto, api, client, browser fleet, jobs). There is no Helm chart, no operator and no
CRD. The artifact is *software a customer runs in their own cluster* — not compute we sell.

Three deployment models, and they have almost nothing in common:

| Model | Who runs it | Who deploys | Can we attest? | Real competitors |
|---|---|---|---|---|
| **(i) Hosted SaaS by us** | Us, multi-tenant | Us | Yes — but we are the host | Vercel for Platforms, Cloudflare, Netlify |
| **(ii) Managed single-tenant** | Us, inside the customer's cloud account/VPC | Us, in their estate | Yes | System integrators, platform consultancies, the customer's own team |
| **(iii) Self-hosted software** | Customer's platform team | Their cluster, through our release controller | Yes — our controller is in the path | **Free OSS** (Payload, Directus, Strapi, Backstage, Appsmith/Budibase, Medusa), and "build it ourselves" |

**Under (iii), which is what we build today, Vercel is not a competitor.** It is not in the customer's cluster, it
cannot serve that buyer, and the buyer is not choosing between us and a CDN. The competitive fight changes completely:

- We are compared to **free**: Payload/Directus/Strapi give self-hosted CMS + admin for $0; Backstage is the standard
  internal-developer-portal; Appsmith/Budibase self-host for free. The question is "why pay for this instead of the
  OSS stack we already run?" — a *value* fight, not a *price-per-site* fight.
- We are compared to **"our platform team can build it"** — the real incumbent is the buyer's own engineering
  capacity, not a vendor.
- Our differentiators become relevant in a way they were not before: **tenant isolation, permission projection,
  fleet-scoped releases, and an exportable record** are exactly the things a self-hosted OSS stack does *not* give
  you, and exactly what a platform team would otherwise spend a quarter building badly.

**The structural risk in §9 changes too.** The "wedge inverts" argument assumed model (i): if we host, we compete with
the hosts; if we are a bolt-on, we cannot see the artifacts. Under (ii) and (iii) **the inversion dissolves**, because
our software sits inside the customer's estate and performs the deploy. The observer problem was a property of the
hosted model, not of the product.

**What replaces it is a different, harder problem:** self-hosted software is sold to people who run Kubernetes, and
they expect a maturity level a kustomize base does not yet provide — Helm chart or operator, documented upgrade path,
backup/restore, air-gap story, RBAC scope and egress that a security team will approve, version skew across their
cluster, and support when *their* CNI or storage class is the problem. That is the actual work, and it is packaging
work, not feature work.

**Unresolved and decisive:** which model we sell. (iii) is what exists; (ii) is the highest-value variant (we operate
it, they keep the data boundary, and we can attest); (i) is the one that requires fighting the hosts. The rest of this
document's pricing ($799 + $39/tenant) assumes a per-tenant subscription and fits (i) and (ii); under (iii) the likely
shape is an **environment/platform licence plus support**, which is a different packaging decision and has not been
researched yet.

---

## 7. What to build next (in this order, nothing else)

1. **Independent verifier + signed export** — the record, the chain and the export already exist and are wired; what is
   missing is a standalone verifier (specified in [RFC-RELEASE-RECORD-VERIFIER](RFC-RELEASE-RECORD-VERIFIER.md)) so a
   third party can check a bundle without importing our code, plus signing configured everywhere we claim assurance.
   Nothing customer-facing ships before an export can be checked by someone who does not trust us.
2. **One live client domain with an observed rollback** — closes the four open P0s (custom domains, SSL, deployment
   verification, real external webhook). If this cannot be done in a week, every date in this document is fiction.
3. **Packaging for someone else's cluster** (if we sell model (iii) — see §6.4) — Helm chart or operator, documented
   upgrade path, backup/restore, air-gap story, and an RBAC/egress surface a security team will approve. Today only a
   kustomize base plus a local overlay exists; there is no upgrade path at all. For self-hosted buyers this *is* the
   product, and it is the difference between "a repo" and "something I can run in production".
4. **30 real tenants on our stack** — measure minutes-to-provision and the blast radius of one bad release across 30.
   Provisioning must be an API, not a runbook.
5. **Billing + metering** — no billing domain exists, and the recommended subscription price is per-tenant per-month.
   Cannot sell what we cannot invoice. (Under model (iii) this becomes a licence/support line instead — see §6.4.)
6. **Defer:** commerce depth, collab polish, personalization, admin breadth. Four domains get deleted or frozen to be
   excellent at one — the portfolio is why we demo well and lose every feature comparison.

---

## 8. Experiments before code (4 weeks, $0)

| # | Test | Pass bar | If red |
|---|---|---|---|
| E1 | Put one real client domain live; perform and observe a rollback | live in ≤1 week | The 11-week plan is six months; stop quoting dates |
| E2 | 10 agency calls; ask them to *produce the document* their client demanded | ≥3 produce it, ≥2 name a lost deal, ≥2 name a client + price ≥$799 | This is an OEM product, not an agency platform |
| E3 | **Hosted model only:** 5-day Vercel-for-Platforms spike vs 5-day 30-tenant run on our stack | spike reproduces <40% of the surface | The wedge is a Vercel feature; do not sell model (i) |
| E3b | **Self-hosted model:** a stranger stands up `deploy/` on their own cluster from the docs alone, then performs a release and a rollback | working in ≤1 day, zero help from us | Packaging is the product; fix install before selling |
| E4 | Show a Lovable publish log beside our release record to 3 security buyers | ≥2 see a difference that matters | The record is a feature, not a purchase |

Write the stop number **before** the first call. If E2 fails, the correct decision is to stop selling the platform —
not to research harder. This corpus is 2,400 lines of competitor evidence and zero buyer evidence; more research
cannot fix that.

---

## 9. Risks and erasers (what makes us a feature)

| Eraser | Precursor already shipped | Time |
|---|---|---|
| Vercel ships fleet releases (rings across projects, approval, rollback, export) | `rolling-release/approve-stage` + multi-project SDK + Platforms reference architecture | ~1 quarter |
| Lovable ships an agency console with per-client workspaces | per-app trust centers, partner programme, $400M and security hiring | 1–2 quarters |
| Cloudflare bundles multi-tenant governance | gradual deployments + version affinity + Workers for Platforms dispatcher | ~2 quarters |
| A2UI adds catalogue policy/grants | `catalogId` + `@checks` already in v1.0 | 2–3 quarters |
| Buyer builds it themselves | Vercel's multi-tenant template + an OSS coding agent | ~6 weeks internally |

**Structural risk (model-dependent — see §6.4):** the wedge inverts *only under the hosted model*. If we sell compute,
only the party that deploys can attest what was deployed, so we either become the host (competing with $9.3B Vercel on
infrastructure) or we are a bolt-on that cannot attest. Under the managed-single-tenant and self-hosted models our
software is inside the customer's estate and performs the deploy, so the record is ours to produce. **The risk is
therefore a packaging decision, not a law of the business** — and choosing model (i) is what would make it fatal.

**The erasers in the table above are also model-specific.** Vercel and Cloudflare erasers apply to (i). Under (iii) the
erasers are different and cheaper to watch: an OSS project adding tenant isolation plus release gating (e.g. Backstage
plus a rollout plugin), or Strapi/Directus/Payload shipping per-tenant environments — each of which would remove the
reason to buy rather than the price advantage.

**Watch list — monthly, two hours, no new research pass:** Vercel `rolling-release` API and Platforms docs;
Cloudflare gradual deployments; Lovable partner/agency console and trust centers; A2UI changelog; Vendasta Vibe
(currently Beta, persistent storage "Coming Soon" — our closest channel competitor is weaker than it looks today).

---

## 10. Questions the owner must answer before the next line of product code

Condensed from [S3 §7](research/S3-red-team.md); each has an answer that should stop the build.

1. **Who, by name, has *asked* for this?** If the answer is a persona, stop.
2. **Can we put one client domain live, with an observed rollback, this week?** No → the plan is six months.
3. **What did the last person who needed this do instead, and what did it cost?** If "separate Vercel projects and a
   spreadsheet", note Vercel documents that architecture as first-class.
4. **What annual figure makes moving 20 client sites worth it, and who signs it?** At $994/mo the delta is $104–488
   and migration dominates; at a figure that justifies migration, we are too expensive.
5. **Does an agency actually want a discoverable record of its own approvals?** Evidence can be used against the party
   that kept it.
6. **Which claim answers an IT reviewer's real concern — catalogue injection or data scoping?** The incidents are
   data scoping (16,326 exposed Supabase DBs; 170+ of 1,645 scanned Lovable apps via CVE-2025-48757). We have been
   rehearsing the wrong answer.
7. **What do we say when the buyer says "Lovable Business is $50 and includes SSO, audit logs, publish approval,
   scanning and a trust center"?** Honest answer today: "we host your server." Twenty times the price is not an
   answer.
8. **Which four of our ten domains would we delete to be excellent at one?** If none, we are a portfolio, not a
   company.
9. **Do we have the right to say "audit-ready" when the integrity hash is a column nothing writes?** No. Ship it.

---

## 11. Method and how this document stays honest

- Seven tracks in [`research/`](research/), one file each, every claim `| claim | source | date | confidence |`.
- Three synthesis passes: candidate scoring ([S1](research/S1-candidate-entries.md)), positioning/motion/pricing
  ([S2](research/S2-gtm-pricing.md)), adversarial review ([S3](research/S3-red-team.md)).
- Registers with explicit unknowns: `Unverified / assumption` sections are part of each file, not omissions.
- Tracks carry a **verification pass** convention: when tooling or a source improves, the track is re-read and rows
  are upgraded in place, with the pass number recorded. That is how this file is updated without losing the trail.
- Known gaps, carried forward: no agency interview or rate card (T3); Webflow/Wix Studio/GoDaddy pricing blocked
  (T1); Bubble/Softr/Glide prices are pass-1 carry-overs (T4); no procurement questionnaire obtained (T6);
  per-location list price does not exist publicly (T7); EU AI Act Annex III slipped to 2027 (T6) — only Article 50
  transparency remains on 2026-08-02, and it does not cover generated code.
- Data-quality catch worth keeping: the widely shared "14 dead AI app builders" list is **self-declared composite
  fiction** (its own text says so). Any deck quoting it by name is quoting invented companies.

## Appendix — Track index

| Track | File | Focus |
|---|---|---|
| T1 | [T1-ai-builders.md](research/T1-ai-builders.md) | 18 builders: artifact, buyer, pricing, ceiling, roadmap language |
| T2 | [T2-funding-outcomes.md](research/T2-funding-outcomes.md) | rounds, valuations, ARR, failures, control-plane comparables |
| T3 | [T3-cms-incumbents.md](research/T3-cms-incumbents.md) | WordPress/Webflow/Wix + headless; procurement, agency channel |
| T4 | [T4-commerce-whitelabel.md](research/T4-commerce-whitelabel.md) | commerce economics; per-tenant/reseller requirements |
| T5 | [T5-genui-standards.md](research/T5-genui-standards.md) | A2UI, MCP Apps, json-render, ACP/UCP/AP2 |
| T6 | [T6-governance-trust.md](research/T6-governance-trust.md) | incidents, control vendors, enterprise requirements |
| T7 | [T7-buyer-pricing-gtm.md](research/T7-buyer-pricing-gtm.md) | segments, price benchmarks, sizing, motions |
| S1 | [S1-candidate-entries.md](research/S1-candidate-entries.md) | 17 candidates, scored and tiered |
| S2 | [S2-gtm-pricing.md](research/S2-gtm-pricing.md) | category language, motion, packaging, objections |
| S3 | [S3-red-team.md](research/S3-red-team.md) | erasers, kill list, four-week experiments, founder questions |
