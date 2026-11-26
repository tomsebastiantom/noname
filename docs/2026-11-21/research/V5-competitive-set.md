# V5 — Competitive Set: who sells "release evidence for a fleet of delivered sites" in 2026

Observed 2026-11-21. Method: 19 URL-direct fetch attempts on live vendor sites, 17 returned content, 2 failed
(1 × 404, 1 × blocked). No web search — the discovery engine returned HTTP 429 all session; see "Unverified". Every factual line below was read on the cited page that day.
Inherited, not re-verified: `docs/2026-11-20/research/T3-cms-incumbents.md`, `T6-governance-trust.md`.

## 1. Who owns which layer

| layer | incumbent | price (as published) | what they do NOT do | our overlap |
|---|---|---|---|---|
| Release attestation / evidence | Kosli, Chainloop | Kosli: annual contract, no public price, billed on volume recorded + retention ([kosli.com/pricing](https://www.kosli.com/pricing/)); Chainloop: OSS free, Platform "contact us" ([chainloop.dev/pricing](https://chainloop.dev/pricing/)) | Attest images/artifacts and SDLC events; no subject is a tenant's rendered site at its own domain | Whole attestation record — but ours is site-shaped, not artifact-shaped |
| Fleet / catalog control plane | Port, Cortex, OpsLevel | Port $30–48/seat/mo, Enterprise platform fee + seats ([port.io/pricing](https://www.port.io/pricing)); Cortex and OpsLevel custom, per-developer ([cortex.io/pricing](https://www.cortex.io/pricing), [opslevel.com/pricing](https://www.opslevel.com/pricing)) | Entity model is services/repos/environments; no site, domain, tenant, or release object | Fleet inventory + admin surface; they stop at "who owns this service" |
| Staged rollout + rollback | Vercel Rolling Releases, Cloudflare gradual deployments, Argo/Kargo via Akuity | Vercel Pro $20/mo incl. 1 rolling-release project ([vercel.com/pricing](https://vercel.com/pricing)); Akuity Pro from $495/mo ([akuity.io/pricing](https://akuity.io/pricing)) | Move traffic and revert; the record of "what shipped" is a commit or a dashboard, not a signed exportable statement | Gated release + instant rollback, but wired to evidence a client can check |
| AI builders with an enterprise tier | Lovable, Vercel, Framer | Lovable Business $50/mo, Enterprise platform fee ([lovable.dev/pricing](https://lovable.dev/pricing)); Framer Pro $30/mo, Enterprise custom ([framer.com/pricing](https://www.framer.com/pricing/)) | Governance is over *builders* (who may publish), not over each delivered site's release; platform is vendor-hosted | Multi-brand delivery + audit export; nobody offers per-tenant isolation with self-host |
| Agency / white-label site platforms | Duda | Agency $69/mo, White Label $199/mo, annual $52/$149 ([duda.co/pricing](https://www.duda.co/pricing)) | Agency console yes; no release gate, no evidence record, single vendor runtime, no BYOC | The agency console shape — without a release control plane |
| Headless CMS / site platforms | Directus, Storyblok | Directus Core $89/mo, Team $588/mo, self-host on every tier ([directus.com/pricing](https://directus.com/pricing)); Storyblok Growth $99/mo, Growth Plus $349/mo ([storyblok.com/pricing](https://www.storyblok.com/pricing)) | "Release" = content bundle + environments; no artifact digest, no per-session permission projection at the edge | Content + release authority for the same tenant, in one record |

## 2. Claims table

| claim | source (URL) | date observed | confidence |
|---|---|---|---|
| Kosli has no published price; billing is by "what you need to record and how long you need to retain", annual contracts only | https://www.kosli.com/pricing/ | 2026-11-21 | High |
| Kosli records builds, tests, scans, reviews, PRs, approvals, production deployments "whether changes come from CI or from an unauthorized source", and IaC drift; runtimes include Kubernetes, Lambda, S3, Azure | https://www.kosli.com/pricing/ | 2026-11-21 | High |
| Kosli offers on-prem and a managed single-tenant option for Enterprise | https://www.kosli.com/pricing/ | 2026-11-21 | High |
| Chainloop Community Edition is free/OSS, self-hosted, and lacks UI + curated policy library; Platform edition is contact-for-pricing with Cloud, BYOC, and airgapped deployment | https://chainloop.dev/pricing/ | 2026-11-21 | High |
| SLSA provenance's subject is the set of artifacts a build produced; the predicate describes build definition, builder, and run details — nothing about serving or a live URL | https://slsa.dev/spec/v1.1/provenance | 2026-11-21 | High |
| Vercel Rolling Releases is available on Pro (one project) and Enterprise (custom limits); stages are traffic fractions, last stage is 100%, Instant Rollback aborts | https://vercel.com/docs/rolling-releases | 2026-11-21 | High |
| Vercel audit logs appear only at Enterprise; SAML SSO is $300/mo; "Multi-tenant support" is listed as a platform row | https://vercel.com/pricing | 2026-11-21 | High |
| Cloudflare gradual deployments split a Worker's traffic across versions, roll back to a prior version, and only accept the last 100 uploaded versions | https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/ | 2026-11-21 | High |
| Kargo is a continuous-promotion layer for multi-stage promotion of container images, manifests and Helm charts across environments on Kubernetes | https://kargo.io/ | 2026-11-21 | High |
| Akuity Pro starts at $495/mo (1 Argo CD + 1 Kargo instance, 50 apps, 50 stages); searchable audit records are 6 months on Pro vs 1 year on Enterprise, archive retention 1 vs 2 years; self-hosting is Enterprise-only | https://akuity.io/pricing | 2026-11-21 | High |
| Port: Free to 5 seats, Basic $30/seat/mo, Standard $48/seat/mo, Enterprise custom = platform fee + per-seat; an "entity" is a service, repo, environment or cloud resource | https://www.port.io/pricing | 2026-11-21 | High |
| Cortex prices per seat, customised by org size, with no published price | https://www.cortex.io/pricing | 2026-11-21 | High |
| OpsLevel prices per developer, both plans "get pricing"; Standard caps at 50 users; on-prem and single tenancy are Enterprise-only | https://www.opslevel.com/pricing | 2026-11-21 | High |
| Vanta publishes four tiers (Essentials → Enterprise) and no price — "personalized pricing"; the product is evidence collection against compliance frameworks | https://www.vanta.com/pricing | 2026-11-21 | High |
| Lovable: Free / Pro $25/mo / Business $50/mo / Enterprise platform fee + volume; Enterprise adds audit logs, SCIM, "restrict who publishes and invites", git sync data residency, EU inference, custom SLA | https://lovable.dev/pricing | 2026-11-21 | High |
| Framer: Basic $10/mo, Pro $30/mo, Enterprise custom; Pro includes a staging environment and branching with previews; no self-hosting or audit-export tier is listed | https://www.framer.com/pricing/ | 2026-11-21 | High |
| Duda: Agency $69/mo, White Label $199/mo ($52/$149 annual), unlimited client accounts, custom platform domain and API; all sites are hosted by Duda on AWS | https://www.duda.co/pricing | 2026-11-21 | High |
| Directus: self-hosting on every tier; Cloud Core $89/mo (3 seats, 25 collections), Team $588/mo (10 SSO seats), Enterprise custom; an Agency Program exists (referrals, discounts, co-marketing) | https://directus.com/pricing | 2026-11-21 | High |
| Storyblok bills per space: Starter free, Growth $99/mo, Growth Plus $349/mo, Premium/Elite custom; Release Management, Pipeline Stages and Environments appear only at Premium+; multi-space content distribution only at Elite | https://www.storyblok.com/pricing | 2026-11-21 | High |
| Payload has no reachable pricing page at the canonical URL (HTTP 404) | https://payloadcms.com/pricing | 2026-11-21 | High (that it 404s) |

## 3. Q1 — Release/evidence vendors

**What they attest.** The whole category is build-shaped. SLSA provenance defines its subject as the artifacts a
build produced and records `buildDefinition`, `builder.id`, inputs and dependencies ([slsa.dev/spec/v1.1/provenance](https://slsa.dev/spec/v1.1/provenance)).
Kosli is the most delivery-adjacent of the set: it records production deployments — including unauthorised ones —
plus IaC drift, across Kubernetes, Lambda, S3 and Azure, and can be deployed on-prem or as a managed single tenant
([kosli.com/pricing](https://www.kosli.com/pricing/)). Chainloop ships a free OSS evidence store with policy and
framework engines (SLSA, SSDF, CRA, DORA, NIS2 curated in the paid edition) and offers Cloud, BYOC and airgapped
deployment ([chainloop.dev/pricing](https://chainloop.dev/pricing/)).

**What they charge.** Kosli publishes nothing and sells annual contracts sized by recorded volume and retention
([kosli.com/pricing](https://www.kosli.com/pricing/)). Chainloop's OSS edition is free and the Platform edition is
quote-only ([chainloop.dev/pricing](https://chainloop.dev/pricing/)). Vanta, the compliance-evidence analogue,
likewise publishes tiers but no price: "personalized pricing" ([vanta.com/pricing](https://www.vanta.com/pricing)).

**Do they touch marketing/business websites.** No. Kosli's runtime list is infrastructure (K8s, Lambda, S3, Azure)
and its evidence unit is a change event in an environment, not a rendered page at a customer domain
([kosli.com/pricing](https://www.kosli.com/pricing/)). Chainloop ends at the evidence store and policy result
([chainloop.dev/pricing](https://chainloop.dev/pricing/)). Nothing found in this cluster models a per-tenant site,
a domain, or what HTML was actually served.

## 4. Q2 — Internal developer portal / fleet platforms

Port publishes real prices — Free to 5 seats, Basic $30/seat/mo, Standard $48/seat/mo, Enterprise as platform fee
plus per-seat ([port.io/pricing](https://www.port.io/pricing)). Its own definition of the modelled unit is a
service, repository, environment or cloud resource — a site with a domain, a release state and a customer-facing
verifier is not in the schema ([port.io/pricing](https://www.port.io/pricing)). Cortex is per-seat and quote-only,
"customized" by org size ([cortex.io/pricing](https://www.cortex.io/pricing)). OpsLevel prices per developer, caps
Standard at 50 users, and reserves on-prem/single tenancy for Enterprise ([opslevel.com/pricing](https://www.opslevel.com/pricing)).

All three are catalogues of *services you run*, not *sites you delivered*: scorecards, ownership, campaigns,
self-service actions. None of the three pages advertises a release artefact, an approval gate that blocks a ship,
or an exportable signed record.

## 5. Q3 — Deployment / release orchestration

**Vercel Rolling Releases** is the strongest commercial answer in this cluster: staged traffic fractions per
project, metric comparison between canary and base, promotion to 100%, abort, and Instant Rollback — plus a REST
API (`start`, `approve-stage`, `complete`, `rollback`) for pipeline use ([vercel.com/docs/rolling-releases](https://vercel.com/docs/rolling-releases)).
It is included on Pro for **one project** and custom on Enterprise ([vercel.com/docs/rolling-releases](https://vercel.com/docs/rolling-releases)).
Approval is a button press, not a policy that blocks an unverified build, and the audit trail sits behind
Enterprise-only audit logs ([vercel.com/pricing](https://vercel.com/pricing)). Nothing exportable is signed.

**Cloudflare gradual deployments** split traffic across Worker versions, roll back to a previous version, and
support version affinity/overrides, bounded to the last 100 uploaded versions
([developers.cloudflare.com](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/)).
Again: traffic control, no approval object, no attestation.

**Argo CD/Rollouts, Flux, Spinnaker** are OSS and were not re-read this pass (see Unverified). **Kargo**, the
commercial-grade successor, orchestrates multi-stage promotion of images/manifests/charts across environments on
Kubernetes ([kargo.io](https://kargo.io/)); Akuity's packaging prices Pro from $495/mo, uses searchable audit-record retention
and archive retention as the tier divider (6 months / 1 year on Pro vs 1 year / 2 years on Enterprise), and puts
self-hosting behind Enterprise ([akuity.io/pricing](https://akuity.io/pricing)). It is also the only vendor read
that sells an *auditable record archive* as a paid dimension at all — and its subject is still a Kubernetes
promotion, not a website.

## 6. Q4 — AI site/app builders with enterprise/self-host offers

Lovable prices Free / Pro $25 / Business $50 / Enterprise (platform fee, volume-based) and puts audit logs, SCIM,
"restrict who publishes and invites", git sync data residency, EU inference and a custom SLA in Enterprise
([lovable.dev/pricing](https://lovable.dev/pricing)). Its enterprise controls govern *who may publish*, not *what
was verified before a given site shipped*, and hosting stays with the vendor — the "GitHub Enterprise, cloud or
self-hosted" line describes the git target, not a BYOC deployment of Lovable
([lovable.dev/pricing](https://lovable.dev/pricing)).

Framer is $10/$30/custom with staging environments, branching with previews, and roles/permissions on Pro, but no
self-hosting and no audit-export tier ([framer.com/pricing](https://www.framer.com/pricing/)). Vercel sells
multi-tenant support, audit logs and BYOC only at Enterprise, custom-priced
([vercel.com/pricing](https://vercel.com/pricing)). Replit, Base44, Webflow and Squarespace were not fetched this
pass (Unverified) — treat that gap as open, not as evidence of absence.

Net: enterprise tiers in this cluster sell *governance over builders*; none sells isolation of one tenant's data
and admin plus a verifiable release record per delivered site.

## 7. Q5 — Headless CMS / site platforms

Directus is the most self-host-friendly: every tier can be self-hosted, Cloud is $89/mo Core and $588/mo Team,
Enterprise is custom, and there is an agency partner programme (referrals, discounts, co-marketing) rather than an
agency deployment console ([directus.com/pricing](https://directus.com/pricing)). Storyblok bills **per space** —
one space in Starter/Growth/Growth Plus — with Release Management, Pipeline Stages and Environments arriving only
at Premium/Elite, multi-space content distribution only at Elite, and SSO/SCIM at Premium
([storyblok.com/pricing](https://www.storyblok.com/pricing)).

In CMS terms "release" means a content bundle plus environments, and multi-tenancy means spaces or projects on one
shared runtime. Neither is a per-tenant isolated deployment whose serving state can be attested. Payload's pricing
page 404s, so its commercial packaging is unverified ([payloadcms.com/pricing](https://payloadcms.com/pricing)).

## 8. Q6 — The honest gap test

1. **Evidence vendors (Kosli, Chainloop, Sigstore/SLSA, Vanta/Drata).** Buyer uses CI + an evidence store today.
   Structurally unserved: an attestation whose subject is a tenant's site at its domain, checkable by the client
   without a Kosli/Chainloop seat ([slsa.dev](https://slsa.dev/spec/v1.1/provenance), [chainloop.dev/pricing](https://chainloop.dev/pricing/)).
2. **IDP (Port, Cortex, OpsLevel).** Buyer catalogs services and owners. Unserved: sites/tenants as first-class
   entities with release state and a per-release record ([port.io/pricing](https://www.port.io/pricing)).
3. **Orchestration (Vercel, Cloudflare, Argo/Kargo/Akuity).** Buyer gets staged rollout + rollback. Unserved: an
   approval that blocks an unverified build *and* produces a signed, exportable statement per tenant
   ([vercel.com/docs/rolling-releases](https://vercel.com/docs/rolling-releases), [akuity.io/pricing](https://akuity.io/pricing)).4. **AI builders (Lovable, Vercel, Framer).** Buyer gets publish control and audit logs. Unserved: self-host/BYOC
   with per-tenant isolation and an export an auditor accepts ([lovable.dev/pricing](https://lovable.dev/pricing)).
5. **Agency platforms (Duda).** Buyer gets a white-label console for hundreds of client sites at $199/mo. Unserved:
   any release gate or evidence at all; everything runs on one vendor runtime ([duda.co/pricing](https://www.duda.co/pricing)).
6. **CMS (Directus, Storyblok).** Buyer gets content environments and (Premium) release management. Unserved: a
   content release that is also a deployable, attested artefact, plus server-side per-session permission projection
   ([storyblok.com/pricing](https://www.storyblok.com/pricing), [directus.com/pricing](https://directus.com/pricing)).

**The strongest supportable "nobody does this" claim:** across the 17 vendor pages read, no attestation subject
is *a delivered website* — SLSA-scoped tooling attests build artefacts
([slsa.dev](https://slsa.dev/spec/v1.1/provenance)), and the platforms that actually serve sites (Vercel,
Cloudflare, Framer, Duda) ship traffic-shifting and audit logs but no signed, exportable, per-release statement
([vercel.com/docs/rolling-releases](https://vercel.com/docs/rolling-releases), [duda.co/pricing](https://www.duda.co/pricing)).
The binding of *(artifact digest → tenant + domain → rendered output)* into one client-verifiable record is
unclaimed territory, not a feature gap inside an incumbent.

## 9. Unverified / assumption

- **Discovery was unavailable.** All web search engines returned Firecrawl HTTP 429 for the whole session; the
  report is URL-direct only. Anything I could not name a URL for is absent, which biases the set toward vendors I
  already knew. Absence of a competitor here is not evidence of absence in the market.
- **Not fetched, therefore unasserted:** Sigstore, in-toto, JFrog, Chainguard, Cycode/ArmorCode, Drata, Backstage,
  Roadie, Argo CD/Rollouts, Flux, Spinnaker, Replit, Base44, Webflow, Squarespace, Payload (404), Sanity,
  Contentful, Sitecore, Optimizely. Prior repo research (`docs/2026-11-20/research/T3`, `T6`) covers some of these
  as of 2026-11-20 and was not re-verified.
- **Payload pricing:** `https://payloadcms.com/pricing` returned 404 — packaging (self-host free vs. cloud tiers)
  is an assumption carried from inherited research, not observed.
- **Price comparability:** Kosli, Chainloop, Cortex, OpsLevel and Vanta publish no number
  ([kosli.com/pricing](https://www.kosli.com/pricing/), [vanta.com/pricing](https://www.vanta.com/pricing)). Any
  statement about their ACV — including whether they land in our 20–60k band — is inference, not fact.
- **Assumption:** auditors and clients will accept a vendor-signed DSSE/in-toto-style statement for a *website*.
  No page read shows a buyer asking for this, or a standard defining it for web delivery. This is the core bet.
- **Assumption:** "per-session permission projection" has no directly comparable product in any cluster read; the
  nearest analogues (Lovable's publish restrictions, Storyblok/Directus RBAC) are editor-side, not serving-side.
- **Vercel tier reading:** "Rolling Releases — 1 project included" on Pro is taken literally; whether Enterprise
  bundles it per-project or per-seat is not published ([vercel.com/pricing](https://vercel.com/pricing)).
