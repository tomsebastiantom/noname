# V1 — Is managed single-tenant "in the customer's cloud" a real, priced market in 2026?

Researched 2026-11-21. Search discovery was unavailable (Firecrawl 429, monthly credits exhausted); every claim below comes from a page fetched and read directly, or from the repo corpus `docs/2026-11-20/research/` (marked "inherited 2026-11-20") with its original URL preserved. Vendor pages are the vendor's own claim; they are marked as such.

## What this means for pricing and packaging (10 lines)

1. The category is real and named: at least ten vendors sell "run our product in your cloud account, we operate it" as a named SKU or plan in 2025–2026 (Aiven, ClickHouse, Redpanda, Zilliz, Qdrant, Grafana, Astronomer, Red Hat, Fivetran, ServiceNow).
2. Nobody publishes a BYOC list price. Six of the ten either gate the price behind an access request or say "custom/contact sales" — treat opaque pricing as the norm, not an accident.
3. Where a rate card *is* public, it is not a SaaS rate: Astronomer's dedicated single-tenant cluster lists at **$2.40/hr (≈$1,752/mo)** before deployments and workers.
4. The recurring money shape is **annual commitment + a support tier**, not per-tenant metering: Aiven requires a commitment deal *and* Advanced/Premium support; Zilliz requires a minimum annual commitment; Grafana sells BYOC as "units ... sold through a contract commitment".
5. Platform fee + consumption splits exist (OpenShift Dedicated: per-4vCPU node/yr **plus** a per-cluster fee; Astronomer: cluster fee + deployment + worker).
6. Some vendors deliberately do **not** price BYOC as a SKU — Fivetran ships Hybrid inside the Enterprise plan, Dagster charges "no compute charge" for Hybrid. Gating beats a new SKU when the point is procurement, not margin.
7. Buyers are not primarily buying cost savings: BARC's 320-company 2026 study puts legal requirements at 61% and "concerns about dependencies on public cloud providers" at 46%, and gives cost no top-three slot.
8. Residency/compliance plus cloud-commitment arbitrage is the bundle to sell — five vendors lead with exactly that pair (Aiven, Grafana, Zilliz, Redpanda, OpenShift Dedicated).
9. The SKU is operationally heavy and the heavy part is *human*: Aiven says BYOC "deployments are not automated"; ServiceNow sells a mandatory paid workshop; BARC finds 44% of buyers blocked by lack of personnel.
10. Pricing implication for us: sell BYOC as a **named annual platform fee (low five figures) + per-environment charge, floored by a committed support tier**, and never as a per-tenant metered rate — the market has already refused to publish one.

## Claims table

| claim | source (URL) | date observed | confidence |
|---|---|---|---|
| Aiven sells BYOC; pricing is custom, requires a commitment deal and Advanced/Premium support; customer pays all infra and gets two invoices | https://aiven.io/docs/platform/concepts/byoc | 2026-11-21 (doc "last updated Oct 23, 2026") | high |
| Aiven: "BYOC deployments are not automated, and they add additional complexity" | https://aiven.io/docs/platform/concepts/byoc | 2026-11-21 | high |
| ClickHouse sells BYOC on AWS/GCP/Azure; pricing is behind an approved-access Trust Center request | https://clickhouse.com/cloud/bring-your-own-cloud | 2026-11-21 | high |
| Redpanda BYOC runs the data plane in the customer VPC with a 99.99% SLA and "Enterprise (with annual commitment)" support | https://www.redpanda.com/data-streaming/bring-your-own-cloud-byoc | 2026-11-21 | high |
| Redpanda documents a shared-responsibility model, a BYOVPC/BYOVNet variant where the customer pre-creates network/IAM, and a "Size and Price a BYOC Cluster" page | https://docs.redpanda.com/cloud-data-platform/get-started/cluster-types/byoc/ | 2026-11-21 (page modified 2026-09-01) | high |
| Zilliz BYOC: "Pricing is based on CPU core consumption of the data services and requires a minimum annual commitment" | https://zilliz.com/bring-your-own-cloud | 2026-11-21 | high |
| Zilliz BYOC requires customer-managed Kubernetes (EKS/GKE/AKS) and offers 99.95% SLA | https://zilliz.com/bring-your-own-cloud | 2026-11-21 | high |
| Qdrant Hybrid Cloud runs the data plane in the customer's Kubernetes; Qdrant runs a Kubernetes Operator and receives only metadata; customer owns cluster, LB, storage | https://qdrant.tech/hybrid-cloud/ | 2026-11-21 | high |
| Qdrant on Hybrid Cloud: "It is not a cost shortcut: you still run and pay for the underlying infrastructure" | https://qdrant.tech/hybrid-cloud/ | 2026-11-21 | high |
| Qdrant lists Hybrid Cloud and Private Cloud as "Talk to Our Engineers" (no published rate) | https://qdrant.tech/pricing/ | 2026-11-21 | high |
| Astronomer: "Dedicated single-tenant clusters are available starting at $2.40/hr"; workers from $0.13/hr; deployments from $0.42/hr | https://www.astronomer.io/pricing/ | 2026-11-21 | high |
| Astronomer Astro Private Cloud runs in the customer environment with air-gapped support, in-place Airflow upgrades, 24/7 committer-led support and PS installation | https://www.astronomer.io/pricing/ | 2026-11-21 | high |
| Grafana BYOC runs in the customer's AWS/GCP account (Azure case-by-case); customer pays the cloud provider directly and keeps CSP discounts/credits | https://grafana.com/products/bring-your-own-cloud-byoc/ | 2026-11-21 | high |
| Grafana positions BYOC for "large enterprises ... where SaaS pricing becomes inefficient" | https://grafana.com/products/bring-your-own-cloud-byoc/ | 2026-11-21 | high |
| OpenShift Dedicated CCS = clusters in "an existing AWS or Google Cloud cloud account that you own"; customer pays the cloud vendor directly | https://www.redhat.com/en/technologies/cloud-computing/openshift/dedicated | 2026-11-21 | high |
| OpenShift Dedicated list: $0.171/4vCPU/hr hourly (≈$1,500/yr), $0.114 (≈$1,000/yr) 1-yr, $0.076 (≈$667/yr) 3-yr; price varies by "standard versus bring-your-own-cloud configuration"; 99.95% SLA, 24x7 SRE | https://www.redhat.com/en/technologies/cloud-computing/openshift/dedicated | 2026-11-21 | high |
| OpenShift Dedicated CCS once carried a $263/yr per-cluster fee plus worker-node cuts "up to 79%"; average OSD price cut was 75% | https://www.redhat.com/en/blog/red-hat-openshift-dedicated-price-reduction | 2020-10-07 (read 2026-11-21) | med — dated |
| Fivetran sells "Hybrid deployment" as an Enterprise-plan feature (not a separate priced SKU); region choice is Business Critical | https://www.fivetran.com/pricing | 2026-11-21 | high |
| Dagster supports Hybrid deployments (ECS/K8s/Docker/Azure) and "If you use Hybrid, there is no compute charge" | https://dagster.io/pricing | 2026-11-21 | high |
| Dagster is now part of Prefect (vendor consolidation in the hybrid-orchestration segment) | https://dagster.io/pricing | 2026-11-21 | high |
| ServiceNow formalised "Self-Hosted" (ex on-premise) in 2026: customers own hardware/DB/network, ServiceNow supplies software, upgrade packages, reference architectures, and sells a required workshop; 28 countries | https://www.servicenow.com/community/product-launch-blogs/self-hosted-offering-deploy-the-full-servicenow-ai-platform-on/ba-p/3524144 | 2026-04-30 (read 2026-11-21) | high |
| ServiceNow Self-Hosted GenAI runs on customer-owned GPUs or BYOK, Now Assist credits are consumed "under the same pricing model as commercial SaaS", and "not all features are at parity" | https://www.servicenow.com/community/product-launch-blogs/self-hosted-offering-deploy-the-full-servicenow-ai-platform-on/ba-p/3524144 | 2026-04-30 | high |
| BARC *Data Sovereignty 2026*: 320 companies surveyed Feb–Mar 2026; 51% rate sovereignty very important (2025: 42%), 76% expect it to rise; legal requirements 61%; dependency on public cloud 46% (+6pts); repatriation initiatives 8%→16%; 43% cite technical hurdles; 44% lack personnel; only 10% have a dedicated budget | https://barc.com/news/data-sovereignty-2026-survey/ | 2026-05-06 (read 2026-11-21) | high — sponsored study (Actian, Exasol, OPITZ, Perforce Delphix, Schwarz Digits, T-Systems) |
| Atlassian ends Data Center (Jira/Confluence/Crowd) 2029-03-28; new-customer sales stop 2026-03-30; existing customers may expand until 2028-03-30; post-EOL maintenance only "by exception" | https://www.atlassian.com/licensing/data-center-end-of-life | 2026-11-21 | high |
| Atlassian exempts Bitbucket and Bamboo Data Center from EOL and gives them a "Hybrid License" (DC + Cloud) because source code "may need to keep being self-managed" | https://www.atlassian.com/licensing/data-center-end-of-life | 2026-11-21 | high |
| Appsmith prices air-gapped and managed hosting as paid add-ons; Enterprise $2,500/mo for 100 users | https://www.appsmith.com/pricing — inherited 2026-11-20 | 2026-11-20 | med — inherited, not re-read |
| Retool's Enterprise self-hosted/air-gapped tier is custom-priced; Team $10/builder, Business $50/builder | https://retool.com/pricing — inherited 2026-11-20 | 2026-11-20 | med — inherited, not re-read |

## 1. Who explicitly sells BYOC / managed single-tenant (2025–2026)

| vendor | segment | what exactly is sold | source |
|---|---|---|---|
| Aiven | data infra | BYOC "custom clouds" in your AWS/GCP/Azure/OCI account | https://aiven.io/docs/platform/concepts/byoc |
| ClickHouse | data infra | BYOC on AWS/GCP/Azure, "designed for large-scale deployments" | https://clickhouse.com/cloud/bring-your-own-cloud |
| Redpanda | data infra | BYOC + BYOVPC/BYOVNet data plane in your VPC | https://docs.redpanda.com/cloud-data-platform/get-started/cluster-types/byoc/ |
| Zilliz | AI infra (vector DB) | BYOC on your EKS/GKE/AKS | https://zilliz.com/bring-your-own-cloud |
| Qdrant | AI infra (vector DB) | Hybrid Cloud (your K8s) + Private Cloud (incl. air-gap) | https://qdrant.tech/hybrid-cloud/ |
| Grafana Labs | observability | BYOC in your AWS/GCP account | https://grafana.com/products/bring-your-own-cloud-byoc/ |
| Astronomer | data/devtool | Astro Private Cloud in your environment, air-gap supported | https://www.astronomer.io/pricing/ |
| Red Hat | platform | OpenShift Dedicated Customer Cloud Subscription (your AWS/GCP account) | https://www.redhat.com/en/technologies/cloud-computing/openshift/dedicated |
| Fivetran | data infra | Hybrid Deployment on the Enterprise plan | https://www.fivetran.com/pricing |
| ServiceNow | enterprise SaaS | Self-Hosted (formerly on-premise), 2026 packaging | https://www.servicenow.com/community/product-launch-blogs/self-hosted-offering-deploy-the-full-servicenow-ai-platform-on/ba-p/3524144 |
| Dagster/Prefect | devtool | Hybrid deployments, no compute charge | https://dagster.io/pricing |
| GitLab (contrast) | devtool | Dedicated = single-tenant but in **GitLab's** account, not yours | https://about.gitlab.com/pricing/ |

The distinction that matters: GitLab Dedicated sells *isolation* without giving up the vendor's account; the ten above sell *the account boundary itself*. Two different products, often confused in the market.

## 2. Pricing shape and typical value

**Pattern A — custom + annual commitment (the majority).** Aiven: "custom pricing depending on the nature of your requirements", you pay all infra/traffic, two invoices, and BYOC is only available if "you have a commitment deal with Aiven" and the Advanced or Premium support tier (https://aiven.io/docs/platform/concepts/byoc). Zilliz: CPU-core metered with "a minimum annual commitment" (https://zilliz.com/bring-your-own-cloud). ClickHouse gates BYOC rates behind an approved Trust Center request (https://clickhouse.com/cloud/bring-your-own-cloud). Redpanda's comparison table lists BYOC support as "Enterprise (with annual commitment)" (https://www.redpanda.com/data-streaming/bring-your-own-cloud-byoc). Qdrant lists both Hybrid and Private Cloud as "Talk to Our Engineers" (https://qdrant.tech/pricing/).

**Pattern B — published hourly rate, monthly accrual.** Astronomer: dedicated single-tenant cluster "starting at $2.40/hr" ≈ **$1,752/mo ≈ $21k/yr** for the cluster alone; deployments from $0.42/hr and workers from $0.13/hr are billed separately, and "networking costs are passed through from the cloud provider" (https://www.astronomer.io/pricing/). This is the only fully public "what does managed single-tenant cost" number found.

**Pattern C — per-node subscription + platform fee.** OpenShift Dedicated: $0.171/4vCPU/hr as-low-as (≈$1,500/yr), $0.114 1-yr (≈$1,000/yr), $0.076 3-yr (≈$667/yr), with pricing varying by "standard versus bring-your-own-cloud configuration" (https://www.redhat.com/en/technologies/cloud-computing/openshift/dedicated). The historical CCS structure was explicitly a **$263/yr per-cluster fee plus per-node charges**, with node cuts "up to 79%" (https://www.redhat.com/en/blog/red-hat-openshift-dedicated-price-reduction, 2020) — a clean platform-fee-plus-node template, but dated.

**Pattern D — plan-gated, not separately priced.** Fivetran puts Hybrid Deployment inside Enterprise and region choice inside Business Critical (https://www.fivetran.com/pricing); Dagster charges no compute for Hybrid (https://dagster.io/pricing); ServiceNow keeps Now Assist credits "under the same pricing model as commercial SaaS" on self-hosted (https://www.servicenow.com/community/product-launch-blogs/self-hosted-offering-deploy-the-full-servicenow-ai-platform-on/ba-p/3524144). Reading: BYOC is used as an **upgrade trigger for the top plan**, not as its own P&L.

**What we could not get:** any vendor's actual annual contract value for BYOC. Every number above is list, hourly, or per-node — none is a signed deal.

## 3. Why buyers cite BYOC

Vendor-stated reasons (vendor claims, in their own words): data residency/compliance (https://clickhouse.com/cloud/bring-your-own-cloud, https://qdrant.tech/hybrid-cloud/, https://zilliz.com/bring-your-own-cloud); sovereignty/GDPR/HIPAA (https://www.redpanda.com/data-streaming/bring-your-own-cloud-byoc); "network auditing" and "fine-grained network control" plus "cost optimization" via committed-use discounts (https://aiven.io/docs/platform/concepts/byoc); "SaaS pricing becomes inefficient" at scale and keeping negotiated CSP discounts/credits (https://grafana.com/products/bring-your-own-cloud-byoc/); applying existing cloud savings plans (https://zilliz.com/bring-your-own-cloud); counting spend toward Google CUDs, "100% decrement" (https://www.redhat.com/en/technologies/cloud-computing/openshift/dedicated).

Independent survey with sample size: BARC *Data Sovereignty 2026*, 320 companies, fieldwork Feb–Mar 2026 (https://barc.com/news/data-sovereignty-2026-survey/). Ranking of drivers: legal requirements 61% (down from 69%); internal use of data/AI in core processes 62%; growing data sensitivity 52%; rising vendor dependencies 49%; US political developments 54% (+8); cyber incidents 49%; **concerns about dependencies on public cloud providers 46% (+6)**. Repatriation initiatives doubled from 8% to 16% in a year. Counterweights in the same study: 40% are not yet investing, only 10% have a dedicated budget, 43% cite technical hurdles (up from 26%), and 44% cite lack of personnel. Caveat: vendor-sponsored (Actian, Exasol, OPITZ CONSULTING, Perforce Delphix, Schwarz Digits, T-Systems).

Reading for us: the buying trigger is **residency/regulatory plus procurement arbitrage**, and the binding constraint is **the buyer's own staffing**, not willingness to pay.

## 4. What a vendor must ship to make BYOC sellable

- **Infrastructure-as-code handoff.** Aiven generates a "custom cloud infrastructure template" the customer applies in AWS/GCP/Azure, with a downloadable Terraform template and tfvars (https://aiven.io/docs/platform/concepts/byoc).
- **A shared-responsibility document.** Redpanda publishes one and splits standard BYOC from BYOVPC/BYOVNet where "the customer pre-creates networking and security resources ... the agent does not create or change them" (https://docs.redpanda.com/cloud-data-platform/get-started/cluster-types/byoc/). Redpanda also provisions subnets, IAM roles and object storage inside the customer VPC, and warns "Don't deploy other workloads on the BYOC infrastructure" (same URL).
- **An operator/agent with a minimal trust surface.** Qdrant ships a Kubernetes Operator plus a Cloud Agent that opens only **outbound** 443 to the control plane — "You never open an inbound port or hand Qdrant your cloud credentials" (https://qdrant.tech/hybrid-cloud/). Zilliz connects via PrivateLink and IAM roles "without accessing your data" (https://zilliz.com/bring-your-own-cloud).
- **A stated support tier requirement and a responsibility matrix.** Aiven requires Advanced/Premium support and points to "Aiven responsibility matrix for BYOC" (https://aiven.io/docs/platform/concepts/byoc).
- **Managed upgrade path.** Zilliz: "Upgrades ... are performed via rolling updates, all of which are seamlessly handled by Zilliz, guaranteeing no downtime"; Astronomer lists "in-place Airflow upgrades" (https://zilliz.com/bring-your-own-cloud, https://www.astronomer.io/pricing/).
- **Air-gap option.** Qdrant Private Cloud is for "Air-Gapped Setups" (https://qdrant.tech/pricing/); Astronomer Private Cloud lists "Air-gapped deployment support" (https://www.astronomer.io/pricing/).
- **Compliance attestations.** ClickHouse BYOC is "SOC 2 and ISO 27001 aligned" (https://clickhouse.com/cloud/bring-your-own-cloud); OpenShift Dedicated lists HIPAA, ISO 27001/27017/27018, PCI DSS, SOC 2 Type 2 and SOC 3 with a 99.95% SLA and 24x7 SRE (https://www.redhat.com/en/technologies/cloud-computing/openshift/dedicated).
- **Capacity sizing tooling and a paid onboarding step.** Redpanda publishes "Size and Price a BYOC Cluster" (https://docs.redpanda.com/cloud-data-platform/get-started/cluster-types/byoc/); ServiceNow requires a purchased workshop covering architecture, hardware sizing and operational readiness (https://www.servicenow.com/community/product-launch-blogs/self-hosted-offering-deploy-the-full-servicenow-ai-platform-on/ba-p/3524144).
- **Feature-parity disclosure.** ServiceNow publishes an explicit available/not-available matrix and states "Not all features are at parity with our commercial release" (same URL). Nobody else found does this — a differentiator we could own.

## 5. Failure evidence

- **Atlassian ended the self-managed SKU.** Data Center EOL 2029-03-28; new customers cannot buy from 2026-03-30; existing customers lose expansion rights 2028-03-30; after EOL, maintenance is offered "by exception" only (https://www.atlassian.com/licensing/data-center-end-of-life). This is a self-managed product, not a BYOC product — but it is the clearest documented case of a vendor deleting a deployment-model SKU and pushing everyone to hosted.
- **The exception proves the rule.** Atlassian *exempts* Bitbucket and Bamboo Data Center from EOL and gives them a "Hybrid License" (DC + Cloud), citing that "your source code and CI/CD pipelines are mission-critical, and your organization may need to keep them self-managed" (same URL). The artifact the customer cannot hand over is what keeps a self-managed SKU alive.
- **Margin compression, not retreat, at Red Hat.** OSD was cut ~75% on average with node cuts "up to 79%" and SLA raised to 99.95% (https://www.redhat.com/en/blog/red-hat-openshift-dedicated-price-reduction). Managed-single-tenant pricing has been competed down before.
- **Consolidation.** Dagster is now part of Prefect (https://dagster.io/pricing) — the hybrid/BYOC orchestration vendor set is shrinking.
- **Not found:** any vendor that launched a BYOC SKU and then deprecated it. With search down I could not exhaust this; absence here is not evidence of absence.

## 6. Cost-to-serve

No public source giving engineering/support headcount per managed-single-tenant customer was found. What is documented is the *shape* of the cost, not the number: Aiven states "BYOC deployments are not automated, and they add additional complexity to communicating to the Aiven control plane, service management, key management, and security" (https://aiven.io/docs/platform/concepts/byoc); ServiceNow monetises onboarding as a required workshop (https://www.servicenow.com/community/product-launch-blogs/self-hosted-offering-deploy-the-full-servicenow-ai-platform-on/ba-p/3524144); Astronomer bundles "Professional services installation assistance" (https://www.astronomer.io/pricing/); Qdrant pushes Kubernetes operations onto the customer's platform team by design (https://qdrant.tech/hybrid-cloud/). On the demand side, 44% of BARC respondents cite lack of personnel as a key obstacle (https://barc.com/news/data-sovereignty-2026-survey/) — the support burden partly lands on the customer, which is the only reason BYOC margins can work at all.

## Unverified / assumption

- **No per-customer cost-to-serve figure exists in anything I read.** Any internal model of "N engineers per BYOC account" is an assumption.
- **No signed annual contract value for any BYOC deal.** Astronomer's $2.40/hr is list for a cluster, not a deal; OSD per-node rates are list; ClickHouse, Aiven, Zilliz, Qdrant and Redpanda values are unknown.
- **Market size and growth rate are unverified.** I found vendor SKUs and one sovereignty survey, not a BYOC market-sizing study. "Growing" is supported only indirectly (new 2026 SKUs from ServiceNow and continued investment by ten others).
- **Survey bias.** BARC 2026 is sponsored by six vendors; percentages are self-reported by 320 companies and I read only the press summary, not the full instrument.
- **Inherited claims not re-read today:** Appsmith and Retool pricing rows come from `docs/2026-11-20/research/T1-ai-builders.md` (2026-11-20); I did not re-fetch those pages, so they carry med confidence.
- **GitLab Dedicated price is unpublished** — the pricing page shows "Book a demo"/"Contact us" with no number, so it is excluded from the pricing comparison (https://about.gitlab.com/pricing/).
- **Could not test the failure question properly.** With search discovery down, "no vendor retreated" reflects my fetch list, not the market. A vendor that killed BYOC in 2025 would not surface from the URLs I knew.
- **Red Hat OSD's scope appears narrower than historically.** The current page says "available on Google Cloud" with AWS "in select instances", versus the 2020 post's AWS/GCP/IBM/Azure framing; I did not find an announcement explaining it, so I make no claim about a retreat.
