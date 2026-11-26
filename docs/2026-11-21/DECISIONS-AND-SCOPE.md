# Decisions and Scope — Data Home, Search, Delivery Model

**Status:** decided (pass 1) · **Date:** 2026-11-21 · **Supersedes:** the open questions in
[`../2026-11-20/MARKET-ENTRY-ANALYSIS.md`](../2026-11-20/MARKET-ENTRY-ANALYSIS.md) §6.4, and the Vela question in
[`../2026-07-04/INFRASTRUCTURE_NEEDS.md`](../2026-07-04/INFRASTRUCTURE_NEEDS.md) §Postgres Scaling.
**Why this file exists:** four questions kept resurfacing in conversation that the docs answered inconsistently or not
at all — which deployment model, where Postgres data lives, what search actually is, and what we refuse to sell. Each
is now one decision with a trigger, so it stops being re-argued.

> **Rule for this document:** every decision states *what we do now*, *why*, *the trigger that changes it*, and
> *the cheapest test*. A decision without a trigger is an opinion.

---

## D1 — Delivery model: managed single-tenant + OSS core. Hosted multi-tenant is dropped.

**Decision.** We sell (a) an **OSS, self-hostable core** (kustomize today) for distribution and trust, and (b) a
**managed single-tenant instance**, operated inside the customer's own cloud account or VPC, as the revenue line.
We do **not** sell general-purpose multi-tenant hosting on our own infrastructure.

**Why.** Verified in this repo: `deploy/` is kustomize (base + local overlay) — infra, api, client, browser fleet,
jobs. It is software a customer runs, not compute we rent out.

| Model | Who deploys | Competitors | Verdict |
|---|---|---|---|
| Hosted multi-tenant (us) | Us | Vercel for Platforms, Cloudflare, Netlify — Vercel ships per-tenant projects via SDK **and** rolling releases with stage approval on Pro | **Dropped** — loses on cost, reliability, and distribution |
| **Managed single-tenant** | Us, in their account | System integrators, platform consultancies | **Chosen** — no infra margin risk, data boundary kept |
| **OSS self-hosted** | Their cluster | Free OSS (Payload, Directus, Strapi, Backstage, Medusa) | **Chosen** — distribution engine |

**Why not hosted:** hosting is a commodity with thin margins; the buyer compares us to a $20 Pro plan and a free
tier, while we'd carry the uptime and security liability for their client sites. Renting AWS does not rent Vercel's
operational layer.

**The observer advantage.** Under managed single-tenant and self-hosted, our release controller performs the deploy
*inside* the customer's estate, so it can attest what shipped. This dissolves the "wedge inverts" objection that
applies only to hosted models.

**Trigger to revisit:** never for hosting-as-product; only if a customer demands we run it on our own metal *and*
signs a contract that covers the liability.

---

## D2 — Postgres: one instance, pooled, backed up. No Vela, no separation, no replicas yet.

**Decision.** Default equals **one Postgres (managed, or CNPG/StatefulSet when bundled) + PgBouncer + tested
backups/PITR**. No read replicas, no Patroni, no Vela, no compute/storage separation.

**What the docs already planned** ([INFRASTRUCTURE_NEEDS](../2026-07-04/INFRASTRUCTURE_NEEDS.md)): Phase 1 (50
stores) StatefulSet + 1 replica + PgBouncer → Phase 2 (200) + 2 replicas + Patroni → Phase 3–4 (500+) Vela. The
[ladder is right]; **what it lacks is the durability gate that must come first.**

**Verified state of the repo today (2026-11-21):**

| Item | State |
|---|---|
| Schema migrations | ✅ `0000_baseline` verified to rebuild an identical DB; live DB baselined; `db:migrate` is a no-op |
| Postgres manifest | ⚠️ `Deployment` + `Recreate`, 10Gi PVC on cluster default provisioner, **1Gi memory limit**, single instance |
| PgBouncer | ❌ none |
| Pool size | ⚠️ `postgres(connectionString, { max: 10 })` in `server/src/drizzle.ts`, shared by API + 7 in-process BullMQ workers |
| Backup / PITR | ❌ none anywhere in `deploy/` or `scripts/` |
| Restore drill | ❌ never performed |

**Order of work (durability before topology):**

1. Backup job (`pg_dump` → S3) **and one performed restore** into a scratch DB with row-count comparison.
2. PgBouncer in front; pool size env-tunable (remediation item 2.28).
3. Raise the 1Gi limit — an OOM-killed Postgres mid-write is worse than a crash.
4. Only then consider a read replica.

**Vela — deferred, with a trigger.** Verified upstream 2026-11-20
([repo](https://github.com/simplyblock/vela)): Vela requires **KubeVirt** (its autoscaler manages QEMU VMs in
Kubernetes) and a **distributed copy-on-write block storage layer over NVMe-oF**. It is not a database upgrade; its
component list (Keycloak, Kong, PostgREST, Realtime, storage) is a **competing platform layer** that duplicates our
identity, API and storage. Adopting it means two sources of truth for sessions.

> **Trigger:** revisit only at **>500 tenants**, or when a named customer contractually requires
> instance-per-tenant isolation *and* instant production branches. Then evaluate **managed Neon** first — Vela's
> autoscaling is a fork of Neon's — and run a spike on a throwaway cluster before touching data.

**Compute/storage separation — the policy.** At the **platform** level we already have it: api/workers are stateless,
state lives in Postgres, Dragonfly, ClickHouse, S3. At the **database** level we do not adopt it: it buys independent
scaling, instant clones and shared-storage replicas — none of which is needed at 36 tables and a handful of tenants,
and it costs a distributed system to operate. Buy it (managed) when the trigger fires; don't build it.

---

## D3 — Search: a port, with Postgres as the floor and vendors behind it.

**Decision.** One `search()` port. Postgres FTS + `pg_trgm` is the default every tenant gets — no new service.
Meilisearch is the first delegated adapter; Algolia only when a tenant already pays for it.

**Why.** Current search is `ILIKE` substring matching — not the specialist floor, but also not worth a new
infrastructure dependency. Postgres already ships tsvector ranking, trigram fuzzy matching and per-language configs,
and we already run Postgres.

**Non-negotiables (these are ours, not the vendor's):**

- **Permission filtering happens server-side at query time**, using the session's capability projection. A search that
  leaks a component the session may not see is worse than a basic search.
- **Per-locale indexing** — we support tenant locales, so stemming must be configured per language.
- **Index lifecycle** — index on publish, re-index on change, delete on unpublish.

**Trigger for Meilisearch:** a tenant needing instant/faceted search at catalogue scale (~100k+ products), or any
tenant whose locale coverage Postgres handles badly.

---

## D4 — Research tooling: no keyless scraping as a dependency.

**Decision.** Web search for agents runs on **a keyed provider (Tavily/Exa/Firecrawl) or a self-hosted SearXNG**.
Keyless scraping is a stopgap, never a dependency.

**Why.** Verified 2026-11-21: the only READY search engine on this machine is Firecrawl's keyless tier — **1,000
credits/month, metered per IP per day** — and a normal research session (7 agents × ~15 page reads) exhausts it,
returning HTTP 429 with a 22-hour retry. Fetching still works through the built-in `local` engine; only discovery
breaks. The bottleneck is access, not code: modifying the client does not change anyone's anti-bot policy.

**Options, in order:** (1) a free Tavily/Exa key in `~/.modsearch/config.json` — five minutes; (2) self-hosted SearXNG
plus a provider — no vendor, own rate limits; (3) scraping — fragile, last resort.

---

## D5 — What we sell, and what we refuse to sell.

**Decision.** We sell **accountability for a fleet of delivered tenants**: provision → permission-projected UI →
gated release → exportable record, across many isolated sites. The agent that builds and the agent that watches are
*interfaces to that*, not separate products.

**Explicitly not the product:** AI site/app building (generation is free: Base44 $16/mo unlimited apps; A2UI 1.0 is a
public standard), commerce depth, a component marketplace, per-visitor CRO, and hosting.

**Why it survives the comparison:** the builders cannot follow us here without accepting responsibility inside
customer estates — Lovable's own security page disclaims repository access, CI/CD access and production deployment.
That gap is structural, not a feature gap.

**The policy that follows:** integration is not sold as "cheaper" (an agency with 40 sites spends ~$4–6.4k/yr; we
would charge more), it is sold as **the only way to get the seam**. Depth is delegated to specialists and billed by
them; we bill for coherence and the record.

---

## D6 — Attestation is internal release engineering. It is not a feature, and it is not for sale.

**This supersedes D5 in full, and any sentence in any earlier document that treats attestation as a differentiator, a
wedge, a customer capability, or something to "keep as a feature".**

**What it is.** `domains/attestation` — the in-toto/SLSA statements, the DSSE signatures, the per-org hash chain, the
JSONL export — exists for exactly one purpose: **releasing this platform properly.** Knowing what we shipped, being able
to check it, and being able to roll it back. It is release engineering for our own software, nothing else.

**What it is not.** Not a customer-facing feature. Not a product line. Not a differentiator. Not a reason anyone buys.
Not something to demo, price, market, roadmap for a customer, or raise in a sales conversation. It does not appear in
any pitch, deck, pricing page, onboarding flow, or customer-facing document.

**Owner's words, recorded because they outrank every analysis in this repo:** *"Please forget attestation. It's not a
feature, we don't care. That is just a feature that we built to support our platform releases. We want to do platform
releases properly. That is the only aim."* And earlier: *"I don't think verification … is anything that we care about.
Every time you do market analysis, you tell me verifiable build is the biggest thing we have built. That sounds stupid to
me."*

**Consequences, stated so they stop being argued:**

- The code stays and is maintained **because it is how we release**, never because a buyer asked for it.
- The standalone verifier named in the RFC is an **internal engineering task with no sales deadline**, or it is dropped.
  It is not a P0 for revenue.
- If a customer ever asks for release evidence, that is a fresh discovery exercise, not an assumption we carry into the
  roadmap. No document may pre-empt it.
- Every market document written before this one that cites the record as a moat or wedge is **wrong and must not be
  quoted** — including pass 1 (`MARKET-ENTRY-ANALYSIS.md`), pass 2 (`MARKET-ANALYSIS-WHERE-TO-SELL.md`), and the V-series
  research tracks.

**Why this keeps happening:** three analyses in a row inherited the framing from this repo's own RFCs and treated an
internal engineering practice as a product. The fix is this decision, not another research pass.

**Trigger to revisit:** never as a product. Only if release engineering itself needs more than it has today (for
example, verifying releases across multiple regions).

---

## D7 — Owner correction (2026-11-21): the buyer is starting a business, not buying a website

**Decision.** The buyer is **someone who wants to do something** — launch or operate a platform business (bookings, a
marketplace, a vertical storefront, a membership/directory) — and who brings either domain access or distribution.
Agencies are a channel at best and were the wrong wedge (pass 2). "Clone a big site" is a *capability demonstration*,
not the product: the product is that the clone is a running business system, not a codebase.

**Why:** this is the segment where the time saved is worth money to the buyer directly (they are spending their own
capital or their runway), where no procurement committee stands between the demo and the invoice, and where our breadth
(commerce + CMS + analytics + agents + multi-tenant) is an asset rather than a list of features to defend.

**Trigger to revisit:** ten qualified starters and no paid pilot in 45 days.

**Cheapest test:** see the 30-day test in [`PLATFORM-PLAY.md`](PLATFORM-PLAY.md).

---

## Scope — next 90 days (**superseded 2026-11-21 by D6/D7; retained for the trail**)

**In scope (in this order):**

1. **Independent verifier + signed export** — the attestation record exists (`domains/attestation`, 45 tests, wired in
   `bootstrap.ts`, `GET /api/releases/:id/record`). What is missing is the standalone verifier the RFC specifies, so a
   third party can check a bundle without importing our code. Until it exists, the record can be produced but not
   independently checked.
2. One live client domain with an observed rollback.
3. Backup + performed restore (D2 step 1) and PgBouncer.
4. Search port + Postgres FTS floor.
5. 10 agency calls with the document test.

**Out of scope:** read replicas, Patroni, Vela, compute/storage separation, hosted multi-tenant, commerce depth,
component marketplace, billing beyond a licence/invoice.

**Falsifiers that stop the plan (written before the calls):** no live domain in a week; fewer than 3 of 10 agencies
produce a real questionnaire; a 5-day Vercel spike reproducing >60% of the tenant+release surface.

---

## Scope — revised under D6/D7 (2026-11-21)

**In scope, in this order — everything here is something a buyer's launch actually depends on:**

1. **Custom domains + TLS per tenant.** Every real business launches on its own domain; today tenancy resolves from the
   subdomain label only (`packages/workers/src/resolve-slug.ts`).
2. **One vertical, shipped end to end** — booked appointments or a marketplace listing flow, chosen on evidence in
   [`PLATFORM-PLAY.md`](PLATFORM-PLAY.md) — as a template an operator can be live on in a day.
3. **Self-serve onboarding:** sign up → tenant created → domain connected → content published, without us in the loop.
   Measured as time-to-first-published-site, target under one hour.
4. **Billing that a founder can pay** (card, monthly) — the buyer is spending their own money, not procurement's.
5. **Two real businesses live on the platform**, run by operators who are not us. This replaces "two references".

**Internal, not a customer item:** release engineering for our own platform — including the attestation code and, if
release practice needs it, the standalone verifier. It is maintained as engineering hygiene under [D6](#d6--attestation-is-internal-release-engineering-it-is-not-a-feature-and-it-is-not-for-sale),
and it never appears in customer-facing material.

**Out of scope:** SOC 2, AWS/Azure marketplace listings, enterprise/agency sales motions, any customer-facing
verification or "attestation" feature, read replicas, Patroni, multi-region.

**Falsifiers, written before the work:** no operator live within 6 weeks of the template shipping; the template itself
takes longer than 3 weeks; ten starter conversations produce zero paid pilots.

---

---

## Verification log (what was checked, not assumed)

| Claim | How checked | Result |
|---|---|---|
| Server domains | listed `packages/server/src/domains/` | 22, not the 17 the README claims |
| Release attestation record | listed `domains/attestation/`, read `statement.ts`/`service.ts`/`bundle.ts`/`api.ts`, checked `bootstrap.ts`, ran its suite | **implemented 2026-11-20** — build + approval statements, DSSE signing, per-org hash chain, JSONL export, `GET /api/releases/:id/record`; **45/45 tests pass** |
| `integrityHash` (evidence) | grep | legacy column, unused — superseded by `payload_digest` + chain |
| Independent verifier | searched `scripts/`, `packages/cli`, `packages/e2e` | **not implemented** — specified in the RFC only |
| Billing/metering | domain list | absent |
| Backup/PITR | search `deploy/`, `scripts/` | absent |
| PgBouncer | search repo | absent |
| Pool size | `server/src/drizzle.ts` | `max: 10`, shared with in-process workers |
| Vela requirements | upstream repo + README, 2026-11-20 | KubeVirt (QEMU VMs) + CoW block storage over NVMe-oF confirmed |
| Search engine availability | `modsearch doctor` | only Firecrawl keyless READY; local fetch works |
| Fetch during 429 | `read_page` twice | succeeded via local engine |
