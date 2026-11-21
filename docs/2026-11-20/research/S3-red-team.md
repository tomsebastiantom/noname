# S3 — Adversarial red team: make the recommendation fail on paper

**Date:** 2026-11-20 · **Author:** agent-17 (synthesis pass 3, red team) · **Parent:** [`MARKET-ENTRY-ANALYSIS.md`](../MARKET-ENTRY-ANALYSIS.md)
**Mandate:** attack, not recommend. The lead merges; I edit only this file.
**Rule I held myself to:** every market claim is dated and linked; every inference is labelled as inference; confidence
labels are carried across from the source track, and restated where I re-verified.

---

## 0. What I read, one mid-pass correction, and the shape of this document

**Read to end-of-file, none truncated:**

| Input | Lines | State |
|---|---|---|
| [`T1-ai-builders.md`](T1-ai-builders.md) | 295 | complete; Webflow, Wix Studio, GoDaddy Airo blocked — rows deliberately thin |
| [`T2-funding-outcomes.md`](T2-funding-outcomes.md) | 320 | complete; aggregator rows correctly marked low |
| [`T3-cms-incumbents.md`](T3-cms-incumbents.md) | 331 | complete; **no agency survey, rate card or interview obtained** (stated in-doc) |
| [`T4-commerce-whitelabel.md`](T4-commerce-whitelabel.md) | 390 | complete (verification pass 2) |
| [`T5-genui-standards.md`](T5-genui-standards.md) | 210 | complete (verification pass 1) |
| [`T6-governance-trust.md`](T6-governance-trust.md) | 303 | complete; in-repo claims were pass-1 carry-overs — I re-checked them in code (§3.4) |
| [`T7-buyer-pricing-gtm.md`](T7-buyer-pricing-gtm.md) | 373 | complete; §F8 and A1–A9 explicitly unverified |
| [`S2-gtm-pricing.md`](S2-gtm-pricing.md) | 518 | complete — **appeared during this pass** (see below) |
| [`../MARKET-ENTRY-ANALYSIS.md`](../MARKET-ENTRY-ANALYSIS.md) | 122 | **a scaffold** — §2–§9 still `_to be filled_` |
| [`../../2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md`](../../2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md) | 168 | complete; self-labelled "design/reference, not implementation proof" |
| [`../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md`](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md) | 323 | skimmed as instructed; its still-open P0/P2 items are load-bearing here (§2 A12, §5) |

**The correction.** When I started, the research directory held only T1–T7 and the canonical doc was an empty scaffold,
so I reconstructed the recommendation from the tracks' "So what" sections and began attacking that. `S2-gtm-pricing.md`
then appeared (written concurrently by another agent) and it **is** the recommendation: P2-led positioning, agency
channel, a four-tier ladder, a wedge sequence, and seven falsifiers. I read all 518 lines before writing and
**re-pointed this document at S2**, because scoring points against a version nobody holds would be worthless.

Where S2 is right and the tracks were wrong, I say so and move on: S2 correctly overturns T7's `$499–$1,500 **per
tenant**` reading (a franchise location is not a dataset with its own compute) and lands on **$19–$49/tenant with a
$799 platform fee**; it correctly resolves the T4-vs-T6 tier-placement conflict ("free the checkbox, charge for the
retention"); and its §3.4 answer to "who pays for verification" is the best reasoning in the corpus. My attack is
therefore aimed at what S2 **asserts and does not test**, and at one thing it never examined (§4.2).

**What survives from my own reconstruction.** Sections §3 (moat vs cost sink), §4 (market movement), §5 (feature-not-a-company),
§6 (kill list), §7 (questions) and §8 (steelman) attack the chosen strategy, not one segment choice, so they are
independent of whether the lead adopts S2's ladder, a narrower OEM bet, or something else.

**Tooling note (so the next agent can reproduce or repair this).** `web_search` is hard down: `firecrawl` keyless 429,
`retry_after_seconds≈85,500` (≈23.7 h). The same failure hit T1, T2, T3, T6 and T7 at different times — meaning **the
entire corpus was assembled without a working discovery layer**, and every track's "we searched and found nothing"
should be read as "we could not search". `read_page` fell back to a local direct fetch and returned full page text for
5 URLs. I did not use `web_fetch` or `pwsh` for network, per instruction.

**Five primary pages I read that no track read, and that change §4** (all 2026-11-20, local fetch, 200 OK):

1. [Vercel for Platforms](https://vercel.com/docs/platforms) — per-tenant isolated projects, `projects.createProject` SDK, multi-tenant *and* multi-project architectures, tenant domains/SSL, preview URLs.
2. [Vercel Rolling Releases](https://vercel.com/docs/rolling-releases) — canary stages, **`rolling-release/approve-stage`** endpoint, instant rollback, REST API; "available on Enterprise and Pro plans".
3. [Vercel Flags](https://vercel.com/docs/flags) — targeting rules, segments, splits, unified dashboard.
4. [Cloudflare Workers gradual deployments](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/) — traffic split by percentage, **version affinity**, version overrides, rollback, per-version Logpush attribution; page **last updated 2026-11-12**.
5. [Lovable — Series C post](https://lovable.dev/blog/series-c) — re-read to verify T2's quotation verbatim (it holds).

I also ran four repository greps to test "we already built it" (§3.4). The result is the single most useful finding in
this pass: **our moat claim and our code are anti-correlated.**

---

## 1. The recommendation under attack (R1), in S2's own words

| Element | R1 as stated in S2 | Ref |
|---|---|---|
| **Category** | "Platform operations for a fleet of web surfaces" — not a website builder, app builder or governance SKU | [§1.1](S2-gtm-pricing.md#L61-L78) |
| **Headline** | P2: "Run 50 client sites on one control plane: per-client isolation, per-client release, per-client audit — without hiring a delivery coordinator" | [§1.3](S2-gtm-pricing.md#L113) |
| **Price frame** | P5 vocabulary ("this is a platform, not a site"), P4 artifact as the proof in the room; P1 and P5 are the two ways we lose if we lead | [§1.3](S2-gtm-pricing.md#L118-L120) |
| **Ladder** | $299 Publish / **$799 Operator** (+$39/tenant, 20 included) / $1,999 Network / from $3,500 Platform; unlimited seats; zero GMV; metered actions with a 2× cap; 20%/25% partner discount + 10% referral | [§3.1–3.3](S2-gtm-pricing.md#L189-L248) |
| **Verification** | Paid by the operator as the **$500 delta** Publish→Operator, on retention + export, never as a SKU; **"not collectible at all until the integrity hash and export ship"** | [§3.4](S2-gtm-pricing.md#L263-L274) |
| **Motion** | Discovery 0–3 wks → **agency wedge 3–14 wks** (3–5 agencies, 10–40 sites, $799+$39, 90 days free, price published day 60) → network 4–9 mo → ISV/OEM 9–18 mo | [§4.1](S2-gtm-pricing.md#L326-L336) |
| **Falsifiers** | F1–F7, incl. F2 "≥2 of 5 will pay ≥$499/mo at day 90" and F5 "does Lovable/Base44/Webflow ship a provisioning API or per-tenant release pointer within two quarters?" | [§6](S2-gtm-pricing.md#L476-L487) |

**R1's six load-bearing claims, and how they fare.** This is the spine of the document; every later section attacks one
of these.

| # | Claim | S2's own basis | What this pass adds | Status |
|---|---|---|---|---|
| **C1** | Agencies at 10–50 client sites feel per-client control as **headcount**, and will pay $799+$39/tenant | Structural inference from tier gating; S2 states plainly that no agency has been asked | Attack survives: the *delta* is $104–488/mo (§2 A5), which is a labour-arbitrage sale, not a platform sale | **Untested, and cheaply fatal** |
| **C2** | The unit is "the tenant", priced $19–49 | Duda $17/project, Kinsta $30/site, BigCommerce $30–100 (capped), Sanity $999/dataset — S2 correctly rejects the $999 analogy | I add: the *substrate* for that unit is now an SDK call (Vercel) — §4.2 | **Reasonable price, commoditised substrate** |
| **C3** | "Same as your hosting, plus the control plane" is a **true, checkable** sentence | Kinsta 20 sites = $740/mo vs our $799 | I add: the control plane is now the hosting vendor's product — so the sentence is true *and* self-defeating (§4.2) | **True, and a trap** |
| **C4** | The $500 verification delta is collectible | Retention + export; Langfuse charges $2,499/mo for audit logs | I add: the tamper-evidence half is unbuilt (repo-verified), so the delta is priced on the one feature we cannot demo — and S2 itself says the demo *is* the artifact | **Priced on an unbuilt feature** |
| **C5** | 3–5 agencies live on real client domains within 11 weeks | "Shortest cycle, we can honour a monthly contract without an SLA" | I add: custom domains, SSL, deployment verification and real webhooks are **open P0 items** — the critical path is engineering, and S2's timeline contains no engineering | **Timeline contradicts the roadmap** |
| **C6** | The window is open ≥2 quarters (F5) | Quarterly read of 4 pricing/changelog pages | I add: F5 watches the **wrong four companies** — the erasers are Vercel and Cloudflare, and the change is already shipped (§4.2) | **Falsifier mis-pointed; window narrower than stated** |

**One methodological note before the attack.** S2's §7 lists its uncertainties honestly — N1–N3 are self-selected
mid-market procurement data, the ladder is untested, agency pain is inference, COGS is unmeasured, the export does not
exist. My most serious charge is that **S2 states these caveats and then does not apply them**: the caveated N1–N3
numbers reappear in the ladder's "Anchor it sits against" row and in conclusion 3; the "agency pain is inference" caveat
is followed by an 11-week plan that assumes the inference is true; and the "not collectible until the export ships" caveat is
followed by a $799 tier whose upgrade reason *is* the export. Stating a caveat does not neutralise it — it relocates
the risk to the reader. §2 is therefore organised around the question S2 never asks: **which of these caveats, if
true, changes the plan rather than the slide?**

---

## 2. Load-bearing assumptions, evidence strength, and the cheapest falsifier

Format: **assumption → what breaks if false → evidence (source, confidence) → cheapest 2–4 week experiment → kill
signal.** Twelve assumptions, ranked by how much of R1 dies with them.

### A1 — Agencies experience this as a capacity failure and will pay for it

**Breaks:** C1, the headline, the whole first-quarter plan.
**Evidence.** The *gap* is well-evidenced: publishing workflows gated at $2,500/mo at Webflow
([T3](T3-cms-incumbents.md#L68), high), releases/rollback Enterprise-only at Sanity/Storyblok/Prismic/Hygraph
([T3](T3-cms-incumbents.md#L71-L79), high), 10–25% published channel margins ([T7](T7-buyer-pricing-gtm.md#L93), high).
The *pain* is not evidenced at all: T3 states it obtained no agency survey, rate card or interview and that its agency
section is "structural inference from tier gating, labelled as such" ([T3](T3-cms-incumbents.md#L129-L137), and its own
"what agencies say is missing" paragraph says **"Do not quote an agency's words from this document"**); T1's
falsification test (i) — "ask 10 agencies whether they would pay ≥$500/mo" — has been open since the track was written
([T1](T1-ai-builders.md#L217)); T7 lists site counts as assumption A1 ([T7](T7-buyer-pricing-gtm.md#L362)); S2 itself
labels it "inference, not testimony" ([S2 §7](S2-gtm-pricing.md#L495-L497)).
So: **a price-gap inference with zero buyer observations.** Confidence that the gap in the price list exists: high.
Confidence that anyone buys against it: **low**.

**Falsifier (2 weeks, $0).** 10 agency calls, in this order: (1) "send me the last client security questionnaire you
received" — a document, not an opinion; (2) "describe your worst deploy incident in the last 12 months and what it
cost"; (3) "what did you pay per client site last year, all-in — draw the invoice". Quote the verified benchmarks back
at them ($15–25/site Webflow, $17/project Duda, $30/site Kinsta) so they cannot anchor us
([T7](T7-buyer-pricing-gtm.md#L87-L100)).
**Kill:** ≤3 of 10 can produce a questionnaire, **or** ≥6 say some form of "clients never ask who approved a deploy".

**A warning about S2's version of this test.** S2's F1 passes if "≥3 describe a capacity **or** approval failure"
([S2 §6](S2-gtm-pricing.md#L480)). That disjunction breaks the experiment: a *capacity* failure ("we can't ship fast
enough") is satisfied by Lovable at $25/mo and is the opposite of a governance demand; an *approval* failure is our
thesis. **F1 as written can pass on evidence that kills the wedge.** Split it into two counts with separate thresholds,
and pre-register what a capacity-only result means (it means we are in the generation business, which R1 rejects).

### A2 — The buyer's alternative is "build it ourselves", not "buy a cheaper platform"

**Breaks:** the entire price frame; this is T7's segmentation rule ("a buyer whose alternative is six months of
engineering anchors at $999–$2,500/mo", [T7](T7-buyer-pricing-gtm.md#L180-L183)) and it is Q7 of T7's open questions.
**This assumption got materially weaker on 2026-11-20, and no track noticed.** Vercel now documents the alternative as a
template: "Vercel for Platforms gives generated apps isolated projects and deployments… **one project and deployment per
tenant**… provisioning customer deployments", with a `vercel.projects.createProject` SDK call, per-tenant custom domains
and SSL, tenant preview URLs, and a reference architecture covering "**tenant isolation, request routing, custom domains,
and provisioning customer deployments**" ([vercel.com/docs/platforms](https://vercel.com/docs/platforms), read
2026-11-20, high). Add [Rolling Releases](https://vercel.com/docs/rolling-releases) on Pro and
[Cloudflare's gradual deployments](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/)
free. The "six months of engineering" alternative is now **weeks**, documented by the vendor, with named customers doing
it at scale (Hashnode, Dub, Mintlify, Plain, Super, Typedream, Universe, Zapier, Instatus, Cal — same page, high).

**Falsifier (5 working days, one engineer).** Timebox a spike: provision 10 tenant projects via the Vercel SDK, attach a
custom domain to each, run one canary release and one rollback, emit a JSON record of who approved what. Record hours.
Then ask 8 buyers "what would you build this on, and how long would your team need".
**Kill:** the 5-day spike reproduces >60% of what we call the release plane — because then the price is set by the spike.

### A3 — Fleet-scoped release control is an unoccupied cell, and the vacancy is an opportunity

**Breaks:** the headline and the "nobody sells it" sentence in every track.
**Evidence for the vacancy:** T1 — "not one of the 18 sells 'one spec, N isolated tenants, per-tenant release + audit'
as a first-class object" ([T1](T1-ai-builders.md#L33-L35), high as a *pricing-page* observation); T4 — "no vendor
documents per-tenant rings", flagged **"low (absence of evidence)"** ([T4](T4-commerce-whitelabel.md#L204),
[T4](T4-commerce-whitelabel.md#L346-L348)); T6 — nobody sells release evidence across a stack the builder does not
deploy ([T6](T6-governance-trust.md#L170-L180), high).
**The counter-prior none of the tracks states.** Eighteen funded teams, several with 5M+ users, have priced per
app/site/seat for years. T1 itself records that Bubble already ships **sub apps + 25 branches + scheduled deployments**
at $349/mo ([T1](T1-ai-builders.md#L146), high), and Shopify ships **scheduled rollouts, automatic rollback and a change
log attributed to staff/app/service** inside a $39/mo plan ([T4](T4-commerce-whitelabel.md#L204-L205), high). The
primitives live inside products with distribution and still nobody sells them as a fleet construct. When a whole market
with strong PM teams converges on the same omission, the prior should be **"that construct does not sell"**, not "they
all missed it". This is the most under-weighted fact in the corpus.
**Falsifier (2 weeks, no build).** Stop asking vendors; ask buyers to *draw* the unit they would budget for. Five
platform buyers, one question: "draw the box you would put a price on — a site, an app, a workspace, or a fleet?"
**Kill:** ≥4 of 5 draw a site/app/workspace; or any incumbent demo shows fleet-scoped rings.

### A4 — The release record is bought because a client's auditor demands it

**Breaks:** C4, the $500 delta, the rung-3→4 transition that S2 calls "the single most important transition"
([S2 §4.2](S2-gtm-pricing.md#L356-L359)).
**Evidence.** The *quote* is the best sentence in the corpus: Lovable's FAQ states it does not clone customer repos,
does not access code inside customer environments, does not require CI/CD access, and does not deploy agents into
customer production ([T6](T6-governance-trust.md#L151), high). The *buyer behaviour* is explicitly untested: T6 says
"if buyers see no difference, the product is a feature" ([T6](T6-governance-trust.md#L235)) and lists the artifact-value
assumption as untested ([T6](T6-governance-trust.md#L259-L260)).
**The structural problem S2 does not confront.** An audit record has value only when an adversarial third party relies
on it. In the agency case that party is the client — who can also simply require the agency to use Webflow or Lovable.
The record's value is **derivative of the agency's MSA**, not of the record. Worse, the record is *discoverable
evidence against the agency*: "here is who approved this and when" is precisely what a claimant's lawyer asks for. S2
assumes the agency wants a discoverable approval trail; it may rationally prefer not to have one. **No track and no S2
section asks an agency whether it wants its own approvals on the record.**
**Falsifier (2–3 weeks).** 10 interviews with two artifacts side by side (a Lovable workspace CSV versus our release
record), and four questions: which would your client's auditor accept, who last asked you for this, what did you send,
and **would you prefer not to have a permanent record of your approvals?**
**Kill:** ≥6 see no difference; zero can name a real audit event; or ≥5 say they would rather not create the record.

### A5 — The ladder's economics work: $799 + $39/tenant, delta +$104 to +$488/mo versus the incumbent

**Breaks:** C1's price, C2's unit, and the motion (S2 §3.6 states the sale is decided by "does this remove ~4 hours a
month of delivery work").
**Evidence.** The ladder is arithmetic over verified comparables and S2 labels it untested-with-a-buyer (correct). The
arithmetic checks out, with one slip: S2's §3.2 says Kinsta at 20 sites is **$740** ($170 + 19×$30) and conclusion 3
says **$770** ([S2 §3.2](S2-gtm-pricing.md#L221), [S2 conclusions](S2-gtm-pricing.md#L512)); 170+19×30 = 740.
**The attack is not the arithmetic, it is the delta.** S2's own §3.6 computes: our 25 tenants = **$994/mo**;
Duda at 25 = $506; Kinsta at 25 = $890 → **+$488 vs Duda, +$104 vs Kinsta**. Two consequences follow, and they point
in opposite directions:

1. **If the delta is small (~$104), the switching cost dwarfs it.** Moving 20–25 client sites (SEO history, DNS, client
   logins, retraining, re-doing layouts) to a 1–3-person vendor with **no SLA, no SOC 2, no export, and no
   self-serve billing** ([S2 §2.2](S2-gtm-pricing.md#L154-L172)) to save or spend $104/mo is not a decision any operator
   makes. The only honest justification is the §3.6 one — labour arbitrage — which makes this **a services
   substitution, not a platform purchase**, and a services substitution is priced against labour, not against software.
2. **If the delta is large enough to justify the migration, it is too expensive**, and the buyer stays on Duda/Kinsta.
   There is no delta that both justifies a platform migration and survives the buyer's comparison.

**And the ACV does not fit the motion.** $994/mo is **$11.9k ACV**. To reach $1M ARR you need ~84 agencies at that
price, each with ~20 migrated client sites — **~1,700 site migrations** — sold by 1–3 people with no self-serve billing.
At one concierge deal a week that is two years. The only tier whose ACV works with a small team is Platform ($42k), and
that requires SOC 2 Type II, a reference network, residency, SIEM and a passed security review
([S2 §4.2 rung 6](S2-gtm-pricing.md#L350-L350)) — i.e. year two at the earliest. **The motion that works cannot reach the
ACV that works before the window in §4.2 closes.** This is the structural break in R1 that S2's rung ladder asserts away.
**Falsifier (2–3 weeks, 8 prospects).** Three-arm price test: $499 / $799 / $1,999 to different prospects; then the
inverse question — "what would make this a no-brainer at $799, and what makes it a no at $499?"; and one question that
settles A5: **"what annual figure makes moving 20 client sites worth it, and who signs that?"**
**Kill:** the modal answer is "we'd have to raise client prices", or the required annual figure exceeds $12k for >50% of
prospects (which prices the Operator tier out and makes Platform the only viable tier — before the SOC 2 exists).

### A6 — The agency channel multiplies us

**Breaks:** C5's exit criteria and the whole 90-day plan.
**Evidence.** Channel margin is verified at 10–25% ([T7](T7-buyer-pricing-gtm.md#L93), high) and S2's 20%/25% discount
is correctly benchmarked. But the channel's own economics are thin: Shopify paid $1.3B to 100,000+ partners —
≈$13k/partner/year, median far lower ([T4](T4-commerce-whitelabel.md#L120-L122), high payout / low arithmetic); T7
concedes a 1–3 person team can reach "hundreds, not thousands" of agencies
([T7](T7-buyer-pricing-gtm.md#L161-L162)); and T7's own arithmetic has the partner rebilling $1,500–2,500/client
([S2 §3.2](S2-gtm-pricing.md#L227-L228)) — which means our $799 is 3–5% of their revenue and they must be persuaded to
add a *second* platform to a delivery stack they already run.
**Falsifier (2–3 weeks).** 5 principals, one ask: "name one client and one price you would put this in front of this
month, in writing, before we build anything."
**Kill:** 0 of 5 will name a client and a number.

### A7 — "We already built it" is an asset

**Breaks:** C3's *raison d'être* — the reason to believe a 1–3 person team can win. Tested in code (§3.4).
**Falsifier (5 days, no new feature code).** Provision 30 tenants on the current stack, run one deliberately bad release
across all 30, and try to produce the evidence pack a client auditor would accept. Measure minutes-to-provision, blast
radius, and whether the pack exists.
**Kill:** >10 minutes manual per tenant, or no exportable pack at the end of the week.

### A8 — The IT-review answer works ("the model writes data against a catalogue, not code")

**Breaks:** S2's strongest written answer to the strongest objection ([S2 §5.3](S2-gtm-pricing.md#L433-L461)).
**This is a category error and an IT reviewer will catch it in the meeting.** The objection "our IT will never allow AI
to write production UI" is about **data exposure**, and the evidence says so: the incidents are missing/absent RLS
(16,326 exposed Supabase databases, [T6](T6-governance-trust.md#L73-L75)), auth logic in the browser with a hardcoded
password ([T6](T6-governance-trust.md#L77)), secrets in client bundles, and publicly deployed internal apps. Veracode's
decisive finding is that **security performance stayed flat across model generations**
([T6](T6-governance-trust.md#L80)). A2UI's "the agent can only request components from a catalogue" is a **UI-injection**
defence; it does nothing about row-level scoping, credential placement or data access — the actual failure class. Answering
a data-exposure objection with an injection defence is the kind of answer that gets a vendor removed from a security
review. The correct answer is permission projection + data scoping + a release record, and it must be *demonstrated on
data*, not on components.
**Falsifier (2 weeks, 5 conversations).** Ask 5 AppSec/CISO reviewers one question: "which of these two claims answers
your concern about AI-generated production software — (a) the model writes declarative UI against a trusted catalogue,
or (b) every data access is scoped by a server-side permission projection with a retained approval record?" Then show
ours. If they pick (b) — likely — S2's headline answer must be rewritten.
**Kill:** ≥4 pick (b), meaning our stated answer is aimed at the wrong risk.

### A9 — The window (C6) is open two quarters, and F5 will detect it closing

**Breaks:** timing and the whole sequencing decision.
**Evidence the window is closing.** Lovable's Series C post: it "will also keep strengthening **security, reliability,
permissions, and governance**", hiring ~450 people "most heavily in machine learning, product, infrastructure, and
**security**", $400M at $13.3B ([series-c](https://lovable.dev/blog/series-c), 2026-08-12, high, re-verified today). It
already ships publishing controls, abandoned-app clean-up, workspace insights, AIUC-1 certification and **a trust center
for each published app** (same page) — note that last one: the *client-facing* artifact S2 markets as the rung-3→4
trigger is now a Lovable feature. Base44 ships a Compliance API ([T1](T1-ai-builders.md#L141), high); Retool ships Data
Access Enforcement and claims to govern "AI-built apps that touch production data" ([T1](T1-ai-builders.md#L142), high);
Glide sells "Require Publishing Approval" at $125/mo ([T1](T1-ai-builders.md#L144), high).
**S2's F5 watches the wrong companies.** F5 asks whether Lovable, Base44 or Webflow ship a provisioning API or per-tenant
release pointer ([S2 §6](S2-gtm-pricing.md#L484)). But the per-tenant provisioning API **already exists** — at Vercel, at
Cloudflare, and it is not on F5's list (§4.2). A falsifier that checks four pricing pages for the wrong four companies
cannot detect the eraser it is meant to detect.
**Falsifier (2 hours, monthly, not 2–4 weeks).** One written trigger list, checked against 6 changelogs monthly: Vercel
Platforms + Rolling Releases, Cloudflare Workers, Lovable, Base44, Webflow, Shopify. This assumption is **not falsifiable
in 2–4 weeks, and that is itself the finding**: an entry whose window closes on someone else's roadmap cannot be
de-risked before that roadmap executes. Cheapest available proxy: one partner-manager email each to Lovable and Vercel —
"is per-client workspace provisioning with per-tenant release rings on the roadmap?" Partner managers answer roadmap
questions to partners far more freely than to prospects, and either answer is decision-relevant.

### A10 — Speed to first revenue: 3–5 agencies live on real client domains within 11 weeks

**Breaks:** C5, the 90-day conversion test, and therefore the entire falsification plan (F2, F4).
**Evidence this is infeasible as sequenced.** Step 1's exit criterion is "3–5 live on real client domains"
([S2 §4.1](S2-gtm-pricing.md#L331)). Four of those words are open engineering on our own roadmap:
Wrangler/Cloudflare deployment, production secrets and bindings, **public host/custom-domain routing**, production
webhook URL, R2 asset deployment, and **rollback and health checks** are all listed as *not done* under P0
([roadmap §P0 item 3](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md#L206-L213)), with custom domains and SSL again
under P2 ([roadmap P2](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md#L272-L284)). S2's own §2.2 lists "we cannot
sign an SLA", "no self-serve tenant provisioning", "no self-serve billing" — and then schedules a live client-domain
migration in weeks 3–14. **The critical path is engineering, and the plan's timeline has no engineering in it.** Eleven
weeks, 1–3 people, concurrently: 10 discovery calls, 3–5 concierge migrations, 4 open P0 items, an integrity hash, an
export, and a pricing page.
**Falsifier (1 week, engineering, not sales).** One spike: put **one** real client domain live with a rollback that we
can trigger and observe. Time it. Then multiply by 5 and add the concierge sessions.
**Kill:** >1 week for one domain, or rollback cannot be demonstrated end-to-end — because then step 1 is 6 months, not 11
weeks, and F2/F4 (day-90 conversion) measure a product that is not yet shippable.

### A11 — F2's $499 test measures something

**Breaks:** the plan's ability to learn anything. F2 is "≥2 of 5 agencies will pay **≥$499/mo** platform fee at day 90"
([S2 §6](S2-gtm-pricing.md#L481)). But the ladder has **no $499 price**: it has $299 Publish and $799 Operator. So F2
tests a price that does not exist on the ladder, and its pass bar ("≥2 of 5") cannot distinguish the entry tier from the
target tier. Related: step 1's "...and ≥2 say yes **or negotiate**" uses "negotiate" as a pass — which any polite counter
satisfies, so the criterion cannot fail. And 3–5 partners cannot distinguish a 20% conversion rate from a 50% one
(F4's threshold).
**Falsifier (design change, 1 day).** Rewrite each criterion as a number with a date and a price: "≥2 sign at ≥$799 with
a start date by day 90", "≥1 prepays", "≥2 bring a second client unprompted". State in advance what a *capacity-only*
F1 result means (A1), and set N=10 rather than 3–5 so the conversion number carries information.

### A12 — 1–3 people can carry the ladder's build

**Breaks:** the sequencing. S2 says it quotes only two of the four tiers in the first quarter
([S2 §3.2](S2-gtm-pricing.md#L208-L209)) — but not quoting a tier is not the same as not building it: the ladder's
Network tier requires a **provisioning API, white-label admin, named-approver policy, SIEM/webhook export, DPA, 99.9%
target**; Platform adds **custom SLA, residency, SCIM, attestation pack, tenant billing pass-through**
([S2 §3.2](S2-gtm-pricing.md#L218)). That is 11 distinct build items, several of which (SOC 2, residency, SIEM) are
programmes, not features — against a roadmap that still has six P0/P2 items open.
**Falsifier (1 day, estimation).** List the six things the *first paying tenant* needs and estimate each in weeks; then
list the 11 tier items and date them. **Kill:** total >12 weeks before the first paid tenant, or any tier item is on the
pricing page before it is dateable.

### 2.1 The three assumptions that actually decide it

If the lead can afford three experiments, run these, in this order, and stop early. All three are four-week, near-zero-cost,
and none has ever been run across seven tracks and one synthesis:

1. **A10 (can we even deliver step 1?)** — one real client domain live with an observed rollback. One week, engineering.
   This is first because it is *ours to know*, requires no buyer, and if it fails, every other experiment is moot.
2. **A1 (demand, asked properly)** — 10 agency calls asking for a document, not an opinion. Two weeks, $0.
3. **A5/A2 (the delta and the substitute)** — 8 prospects on the required annual figure, plus one 5-day Vercel-for-Platforms
   spike. Two weeks. This pair decides whether the price is real and whether the build is defensible.

Everything in §3–§5 informs *how* to run those three; none of it substitutes for them.

---

## 3. Attack the platform story: moat, or cost sink?

### 3.1 The test

A capability is a **moat** only if all four hold. Failing (i) or (ii) makes it a **cost sink**; failing only (iii) or
(iv) makes it **table stakes**.

| Test | Question | Why decisive |
|---|---|---|
| T-i | Can a competitor replicate it in ≤2 weeks of config at ≤1/10 the price? | If yes, it is a feature of the substrate |
| T-ii | Does the buyer *name* it, unprompted, in their own vocabulary? | Buyers budget in nouns they already own |
| T-iii | Is there an invoice line already paying for the equivalent? | Proves budget, not preference |
| T-iv | Would a design partner notice within 30 days if we deleted it? | Separates "we built it" from "it is used" |

### 3.2 Verdict, capability by capability

Verified competitor prices are 2026-11-20 list prices from the tracks; "buyer's word" is judged from vendor vocabulary
and the tracks' procurement sections.

| Built capability | Buyer's word | Shipped by someone else, at what price | ≤2 wks config? | Verdict |
|---|---|---|---|---|
| **Spec layer / layout document → renderer** | none — the phrase appears nowhere in T1–T7 | A2UI 1.0 free/Apache-2.0 with six renderers; json-render 41 components free + code export; MCP Apps; Thesys $0.001–0.002/call ([T5](T5-genui-standards.md#L44-L67)) | Yes — `npm i` | **Cost sink if marketed; keep as IR** |
| **Multi-tenancy** (per-org docs, tenant manifests, slug resolution, tenant registry) | "sub-accounts", "multi-store", "sub apps", "platforms" | Vercel for Platforms: isolated project per tenant via SDK, tenant domains/SSL, preview URLs ([docs](https://vercel.com/docs/platforms)); Cloudflare Workers for Platforms; Vendasta *unlimited* sub-accounts from $99 ([T4](T4-commerce-whitelabel.md#L160)); Bubble sub apps $349 ([T1](T1-ai-builders.md#L146)) | Yes — 12 lines | **Table stakes** |
| **Permission projection** (capability table, edge filtering, Keto relations) | "roles", "RBAC", "SSO" — never "projection" | Retool Data Access Enforcement (table/column/row, enforced on every query, logged) ([T1](T1-ai-builders.md#L142)); every vendor's Enterprise tier ([T1](T1-ai-builders.md#L113-L118)) | Partly — a quarter | **Real engineering advantage under a commodity claim.** Sells as "roles", which everyone has |
| **Release control** (records, tenant pointers, rings/channels, migration policy, rollback, gate verdicts) | "rolling releases", "canary", "staged rollout", "rollback", "publish approval" | Vercel Rolling Releases on **Pro**: canary stages, `approve-stage`, instant rollback, REST API ([docs](https://vercel.com/docs/rolling-releases)); Cloudflare gradual deployments free, with version affinity ([docs](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/)); Shopify rollouts + auto-rollback in $39/mo ([T4](T4-commerce-whitelabel.md#L204)); Glide $125/mo ([T1](T1-ai-builders.md#L144)) | Substrate yes; fleet scoping no | **Thin residual moat, 2–4 quarters.** Vocabulary exists (good); replication nearly free (bad) |
| **Eval / verification** | "evals", "quality gate" — AI-eng vocabulary | Braintrust $0/$249 ([T6](T6-governance-trust.md#L100)); Langfuse self-host free ([T6](T6-governance-trust.md#L101)); Budibase agent evals ([T1](T1-ai-builders.md#L148)); Lovable auto-scan blocks publish ([T6](T6-governance-trust.md#L137)) | Yes | **Cost sink** — COGS against an audience that does not buy it |
| **Audit** | "audit logs", "activity log", "change log" | Lovable logs every publish with attribution + CSV ([T6](T6-governance-trust.md#L139)); Shopify change log attributed ([T4](T4-commerce-whitelabel.md#L205)); Retool logs every query ([T1](T1-ai-builders.md#L142)) | Logs yes; integrity+export no (unbuilt here) | **Table stakes as logs; moat only if integrity/export ships** |
| **Commerce runtime** (11 catalog components, checkout, orders) | "checkout", "orders", "store" | Shopify CA$37 with Canvas + agents; Medusa $29; Vendure €199; Woo free ([T4](T4-commerce-whitelabel.md#L72-L110)) | No — but theirs is free | **Cost sink** |
| **CRDT collaborative editor with agent as peer** | nothing — no buyer in any track asks | Figma design-only; Webflow/Shopify single-editor | n/a | **Demo asset / cost sink** |
| **Analytics + personalization + flags** | "personalization", "A/B", "experiments" | Nosto/DY/Optimizely own it; LaunchDarkly/Vercel Flags free ([T6](T6-governance-trust.md#L97)) | Yes | **Cost sink** |
| **Workflow/machine engine** | nothing | "just build it" | Yes | **Table stakes** |

**Net: one candidate moat (fleet-scoped release intent + evidence) and six cost sinks out of ten built capabilities.**

### 3.3 The cost-sink arithmetic

Every domain in [MARKET-ENTRY §1](../MARKET-ENTRY-ANALYSIS.md) carries permanent prod obligations — migrations, on-call,
security patching, SOC 2 scope, an auditor's sample request — whether or not anyone buys it. Ten domains × those
obligations ÷ 1–3 people means each domain is maintained at ≤⅓ the depth a specialist brings to the same row, and the
specialist usually charges the buyer less than we must. This is not hypothetical: six **customer-facing** items are still
open on our roadmap two months after the platform was described as built
([roadmap P0/P2](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md#L190-L284)).

The breadth is therefore why the platform demos well and why it loses every feature comparison. Vercel beats our edge,
LaunchDarkly beats our flags, Braintrust beats our eval, Shopify beats our commerce, Framer beats our editor, Retool beats
our permission enforcement — and each is free or cheap at our buyer's price. S2's rung ladder then requires **six of
these rows to be deep simultaneously** (isolation, release, record, client editing, fleet provisioning, platform
contract). The ladder is a plan to deepen ten shallow domains with 1–3 people.

### 3.4 The finding that reframes the platform story

I verified "we already built it" in the repository on 2026-11-20 rather than inheriting T6's pass-1 note:

| Claim | Repo evidence | Verdict |
|---|---|---|
| Release control is implemented | `release/` has `service`, `pointer-service` (channels/rings, rollback, platform-pointer fallback), `channel-service`, `environment-service`, `migration-policy`, `verdict.ts`, `retention.ts`, a Postgres adapter and tests | **True — code, not a design doc** ([`release/`](../../../packages/server/src/domains/release/)) |
| Tenant registry is implemented | `tenant-registry/` with schema, service, api, ports, tests | **True** ([`tenant-registry/`](../../../packages/server/src/domains/tenant-registry/)) |
| Eval gate is implemented | `eval/` with `gate.ts`, `job.ts`, `worker.ts`, `results.ts`, `api.ts`, plus `packages/eval` cache | **True** ([`eval/`](../../../packages/server/src/domains/eval/)) |
| Audit is integrity-bearing and exportable | `integrityHash` exists as a **column** and a **port field**; grepping the server for hash computation finds it used in idempotency, tickets, assets, receipts and flags — **never to write `integrityHash`**. No `domains/audit/`. | **False — unbuilt** ([`evidence/schema.ts`](../../../packages/server/src/domains/evidence/schema.ts#L29), [`evidence/ports.ts`](../../../packages/server/src/domains/evidence/ports.ts#L13)) |

**Reframing.** The built half is the half that Vercel and Cloudflare give away with the hosting; the unbuilt half
(integrity binding + export) is the only defensible half. T6's "audit half is design-only" was right; the stronger
statement is that **our moat claim and our code are anti-correlated**. That is the best possible argument for spending the
next quarter *only* on the unbuilt half, and the worst possible argument for selling the built half as a platform. It also
means S2's rung 3 — "the record… here is the export" with "evidence we must be able to show"
([S2 §4.2](S2-gtm-pricing.md#L347)) — cannot be shown. S2 concedes this in §3.4 but still builds a tier whose upgrade
reason is that rung.

### 3.5 What evidence would distinguish a moat from undifferentiated infrastructure

Six tests, each with a numeric pass bar, each runnable inside a month. None has been run by any track or by S2.

| # | Test | Method | Pass bar | Current evidence |
|---|---|---|---|---|
| M1 | **Vocabulary** | 10 discovery calls; count *unprompted* mentions | ≥5/10 name it before we do | none — no track ran discovery |
| M2 | **Invoice** | ask for the line item paying for the equivalent | ≥4/10 produce a line ≥$300/mo | none |
| M3 | **Deletion** | ship one release without the eval gate / without audit; count complaints in 30 days | ≥2 partners notice unprompted | none |
| M4 | **Substitution** | 5-day Vercel-for-Platforms spike (A2) | spike reproduces <40% of surface | unrun; the docs predict it fails |
| M5 | **Counterparty** | 10 artifact comparisons (A4) | ≥5 can name a real audit event | none |
| M6 | **Price-inelasticity** | three-arm test (A5) | ≤1/8 flinch at $799 | none |

The honest reading: **seven tracks and one synthesis produced ~2,400 lines of verified competitor pricing and not one row
of buyer behaviour.** Every moat claim in the corpus is a claim about competitors — the cheapest claim to make and the only
kind that cannot prove a moat.

---

## 4. Where the market moves against us

### 4.1 The builders are bundling the wedge, and they wrote it down

| Threat | Dated evidence | Conf | What it removes |
|---|---|---|---|
| **Lovable states our wedge as its use of funds** | "keep strengthening **security, reliability, permissions, and governance**"; ~450 hires "most heavily in … **security**"; $400M at $13.3B ([series-c](https://lovable.dev/blog/series-c), 2026-08-12) | high | The premise that governance is a neglected layer. It is a funded roadmap |
| **Lovable already ships the surface — including the client-facing one** | Publishing controls, abandoned-app clean-up, workspace insights, **AIUC-1 certification**, scheduled scanning, and **a trust center for each published app** ([same](https://lovable.dev/blog/series-c)); auto-scan blocking publish, edit/approve/publish separated, publish events logged with attribution, CSV export ([T6](T6-governance-trust.md#L137-L139)) | high | S2's rung-3→4 trigger ("the client asks for it") is now a Lovable feature |
| **Base44 sells fleet observability** | Compliance API: "see every app, AI agent, integration and member" ([T1](T1-ai-builders.md#L141)) | high | Enterprise observability of a generated fleet, from the vendor |
| **Retool bundles enforcement + audit** | "set table-, column-, row-level access once… enforced on every query, from every app, workflow, and AI agent"; "unsafe changes blocked, and every query logged" ([T1](T1-ai-builders.md#L142)) | high | The closest architectural twin to permission projection, with an enterprise sales force |
| **Shopify moves release control to $39/mo** | Scheduled rollouts, automatic rollback, change log "attributed to the staff member, app, or service" ([T4](T4-commerce-whitelabel.md#L204-L205)) | high | "Staged rollout + attributed audit" as premium |
| **Glide sells approval at $125/mo** | "Require Publishing Approval", audit logs, project-level roles ([T1](T1-ai-builders.md#L144)) | high | The low end of approval gating |

S2 takes these seriously and answers them well in §5. My addition is narrow and specific: **the client-facing artifact
is now shipped by the incumbent**, which removes the one part of the agency story a client could see, and therefore the
one part a client could ask for.

### 4.2 The hosting platforms are absorbing the substrate — the corpus's blind spot

No track and no section of S2 examined the hosting layer. T2 dismissed Vercel in one clause ("is a *host*, not a
governance layer", [T2](T2-funding-outcomes.md#L186)). As of 2026-11-20 that clause is out of date:

| Platform | What it ships (verified today) | Conf | Consequence |
|---|---|---|---|
| **Vercel for Platforms** | "generated apps **isolated projects and deployments**"; two documented architectures — multi-tenant (one codebase, branding differs) and **multi-project (one project + deployment per tenant)**; `vercel.projects.createProject` SDK; per-tenant custom domains, wildcard subdomains, automatic SSL, programmatic domain management; **multi-tenant preview URLs**; reference architecture for "tenant isolation, request routing, custom domains, and **provisioning customer deployments**"; named builders incl. AI app builders/coding platforms ([docs](https://vercel.com/docs/platforms)) | high | **Per-tenant provisioning is an SDK call**, and our tenant registry competes with a documented pattern plus a starter template |
| **Vercel Rolling Releases** | Canary stages by traffic %, promotion, **`rolling-release/approve-stage`**, abort, Instant Rollback, Skew Protection, full REST API; "available on Enterprise and **Pro** plans" — Pro limited to one project ([docs](https://vercel.com/docs/rolling-releases), page dated Sept 2026) | high | Staged release + approval + rollback + API at a Pro price. The release plane's *mechanics* are a plan feature |
| **Vercel Flags** | First-party flags: targeting rules, segments, splits, unified dashboard across LaunchDarkly/Statsig/Split ([docs](https://vercel.com/docs/flags)) | high | "Ring" semantics are a targeting rule |
| **Cloudflare Workers** | Gradual deployments (split by version), **version affinity**, version overrides, rollback, per-version Logpush `ScriptVersion`; **page last updated 2026-11-12**; Workers for Platforms dispatcher for per-tenant user Workers ([docs](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/)) | high | Same, at the edge, eight days ago, with no separate charge documented |

What survives: **the fleet-scoped registry — one release intent → N tenant pointers → rings → named approver → evidence
pack.** That is real and genuinely absent. But it is now a *thin policy layer over two vendors' deployment APIs*, which
is exactly the shape of thing a platform team ships in a quarter, and exactly the shape that has no price of its own.

**This directly attacks C3.** S2's anchor sentence is "same as your hosting, plus the control plane". The hosting vendor is
now selling the control plane. The sentence becomes: *same as your hosting, plus the part of the control plane our
hosting vendor has not shipped yet* — which is a much harder sentence to say at $799/mo, and an impossible one to say at
$1,999/mo.

### 4.3 Open-source has already priced the spec layer at zero

A2UI 1.0 went stable **2026-11-11** (Apache 2.0, six renderers, agent SDKs in three languages); MCP Apps is authored
jointly by OpenAI and Anthropic maintainers; OpenAI demoted its own proprietary UI format to compatibility aliases;
`json-render` ships 41 components, 6 actions, data binding, React Native and **standalone code export**, free; Thesys
meters generative UI at $0.001–0.002/call ([T5](T5-genui-standards.md#L11-L18), all high). The residue T5 identifies —
permission-aware projection and catalogue curation — is real, but its owners are Google and OpenAI/Anthropic and the
mechanism to add it is a schema field: A2UI already carries `catalogId` and a `@checks` validator, and the spec now
deletes theming entirely ([T5](T5-genui-standards.md#L92), high).

### 4.4 The agent-commerce channel renders someone else's UI

ACP's own docs: "**Agents render the checkout UI**, collect buyer selections and payment credentials"
([T5](T5-genui-standards.md#L78), high). In the fastest-moving commerce channel our layout is not rendered at all, so the
per-visitor differentiation in
[DIFFERENTIATION §1–3](../../2026-08-22/DIFFERENTIATION-WITH-EXAMPLES.md) has no surface there. And the channel where it
*does* apply — the open web — is the one WordPress is losing to "no detectable CMS"
([T3](T3-cms-incumbents.md#L52-L59), med), i.e. to generated output whose layout nobody sells.

### 4.5 The channel we intend to recruit is deflating

Bubble cut staff **2026-11-17** ([T2](T2-funding-outcomes.md#L114), med); Microsoft retires Power Apps App Builder
**2026-11-30** ([T2](T2-funding-outcomes.md#L120), med); Contentful exited at ~half its 2021 mark
([T2](T2-funding-outcomes.md#L100-L104), med); no-code and commerce show **zero new priced rounds** in the window
([T2](T2-funding-outcomes.md#L171-L172)); the average Shopify partner earns ≈$13k/yr
([T4](T4-commerce-whitelabel.md#L121), low arithmetic). A channel with shrinking tooling budgets is a poor multiplier for
a $799/mo line — and S2's plan depends on that channel for its only live reference.

### 4.6 Model vendors took the control plane

OpenAI paid **$1.1B for Statsig** — flags and experimentation — in Sept 2025 ([T2](T2-funding-outcomes.md#L154), high).
The precedent matters twice: the runtime/model vendor **buys** the control plane rather than building it (so a startup in
that slot gets acquired, if it has ARR), and the largest such slot is now filled. Pre-revenue, the 12–18x band that T2
offers as the financing story does not apply — its members (Vanta ~14x, LaunchDarkly ~15x) all have nine figures of ARR.

### 4.7 The clock

| Quarter | If this ships… | …then this part of R1 dies | Observable trigger |
|---|---|---|---|
| **Q1 2027** | Vercel "fleet releases" for Platforms | C3 fully; the Network tier's differentiation | Platforms docs gain a cross-project release page; `rolling-release` API gains a projects array |
| **Q1 2027** | Lovable agency/partner console with per-client workspaces | The agency wedge at source | "Become a partner" gains workspace provisioning; per-app trust center gains a portfolio view |
| **Q2 2027** | Cloudflare bundles Workers for Platforms + gradual deployments + Access + audit as "multi-tenant governance" | The edge layer becomes infra | Cloudflare's multi-tenant solutions page adds governance language |
| **Q2–Q3 2027** | A2UI adds catalogue policy/grants | Permission projection becomes a spec field | A2UI changelog adds `policy`/`grants` |
| **Q1 2027** | Wix/Vendasta ship per-client governance at $99–149 | The SMB governance arbitrage | Vendasta Vibe + sub-account pricing changes |

Four of the five triggers are **documentation changes** — free to watch. There is no excuse for being surprised by any of
them, and a monthly 2-hour changelog review is worth more than another research pass.

---

## 5. What would make us a feature rather than a company

### 5.1 The feature test

(i) The buyer does not use the absorber's platform; (ii) the value persists if the absorber ships it; (iii) there is a
budget line with our name on it; (iv) the switching cost is ours, not the platform's. R1 fails (i) — our buyer must run on
our host to get the record; (ii) — Vercel can ship the registry; (iii) — no buyer has produced a line item; (iv) — the
switching cost is tenant migration, which is our obstacle, not our moat.

### 5.2 The wedge inverts — the central structural criticism

T6's evidence is: builders cannot attest what they do not deploy. The correct inference is not "there is a gap we can
sell into" but **"the only party who can produce that record is the party that deploys the artifacts — i.e. a hosting
platform."** So the wedge, taken literally, forces us to *be* the host. But:

- If we are the host, the buyer must **migrate their entire delivery stack** to get an audit record — the largest possible
  ask, aimed at the buyer least able to migrate. This is precisely the $104–488 delta problem of A5.
- If we are the host, we compete with **Vercel for Platforms and Cloudflare Workers for Platforms** on infrastructure —
  the one fight a 1–3 person team loses by default, against companies at $9.3B ([T2](T2-funding-outcomes.md#L79)) whose
  documentation already describes our architecture.
- If we are *not* the host, we cannot produce the record, and the T6 wedge evaporates.

**S2 uses both halves of this contradiction without noticing.** §5.3's second answer to the IT objection is *"the builder
can tell you what it published; we can tell you what you shipped"* — a sentence that is only true if we deploy everything.
The same section's motion is agency-bolt-on ("nothing about our pitch requires them to move their homepage",
[S2 §5.2](S2-gtm-pricing.md#L415-L417)). Both cannot be true. Either we are the migration (slow, expensive, competitive)
or we are a bolt-on (cannot attest). **The wedge cannot be simultaneously a bolt-on and a source of truth**, and R1
markets it as both.

### 5.3 The six erasers, named

| # | Eraser | Precursor already shipped | Time to erase | What is left of us |
|---|---|---|---|---|
| **E1** | **Vercel ships fleet releases** — release across all projects in a team, rings, approval, rollback, audit export | `rolling-release/approve-stage` + multi-project SDK + Platforms reference architecture ([docs](https://vercel.com/docs/rolling-releases), [docs](https://vercel.com/docs/platforms)) | 1 quarter | A UI and a report format |
| **E2** | **Lovable ships an agency console** | Per-app trust center + "Become a partner" + $400M and security hiring ([series-c](https://lovable.dev/blog/series-c)) | 1–2 quarters | Agencies have no reason to leave |
| **E3** | **Cloudflare sells multi-tenant governance** as a bundle | Gradual deployments + version affinity + dispatcher ([docs](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/)) | 2 quarters | Our edge layer is someone's line item |
| **E4** | **A2UI adds catalogue policy/grants** | `catalogId` + `@checks` in spec v1.0; tenancy explicitly out of scope ([T5](T5-genui-standards.md#L94-L95)) | 2–3 quarters | Permission projection is a YAML field |
| **E5** | **Wix/Base44 or Vendasta bundle per-client governance at $99–149** | Wix Enterprise partner networks; Vendasta unlimited sub-accounts from $99 ([T4](T4-commerce-whitelabel.md#L160-L166)) | 1 quarter | The SMB arbitrage is priced away |
| **E6** | **The buyer builds it** on Vercel's multi-tenant template + OSS coding agent | Both templates are published ([docs](https://vercel.com/docs/platforms)) | 6 weeks, internally | Nothing — they become a competitor, not a customer |

**The specific bundle that erases the wedge:** *Vercel shipping multi-project release rings, or acquiring a release-control
vendor to do it.* The precedent is exact and recent — Datadog→Eppo, OpenAI→Statsig, LaunchDarkly→Highlight
([T2](T2-funding-outcomes.md#L154-L159)). Our wedge sits inside a product Vercel already sells (`Platforms`), on an API
Vercel already exposes (`rolling-release`), following a reference architecture Vercel already publishes (tenant isolation
and provisioning). **That is not an adjacent acquisition; it is a missing feature** — and missing features are purchased at
acquihire prices or not at all.

### 5.4 The one shape that escapes the feature test

**Be cross-platform evidence:** ingest artifacts from Vercel, Cloudflare, Lovable and Shopify, and attest "this specific
thing, deployed there by them, was approved by this named person, and here is the integrity binding". That is Vanta's shape
applied to artifacts instead of org controls — no hosting, no migration, integrations as the moat, and a buyer who uses
somebody else's platform. It is also a different product from the one in this repository, it needs integration surface,
trust, an auditor relationship and SOC 2, and it inherits Vanta's structural vulnerability (the platform can revoke API
access at will). I flag it because it is the only escape route the corpus has not considered and because it reframes the
"we are the host" trap; I do not recommend building it, and it is not a 2-week test.

---

## 6. Kill list

S2's §4.3 kill list is good and I will not repeat it. Below is only what S2 **keeps** that should die, plus what both S2
and the tracks missed. Market reasons only; "hard" is not on this list.

| # | Kill | Market reason | What would revive it |
|---|---|---|---|
| **K1** | **Four tiers on the pricing page in year one** — keep Operator, hide the rest | Publish ($299) is priced against Duda's $149 bundle and has no governance story; Network and Platform require 11 build items including residency, SIEM and SOC 2 ([S2 §3.2](S2-gtm-pricing.md#L218)) which are programmes, not features. A published ladder is a promise; S2 says it quotes only two tiers but still lists four | A buyer who asks for the tiers we have not built |
| **K2** | **"Release rings" as the headline** (keep as a feature) | The mechanics are Vercel-Pro and Cloudflare-free ([docs](https://vercel.com/docs/rolling-releases), [docs](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/)); the vocabulary is LaunchDarkly's and Shopify's; and no buyer has been observed asking for fleet-scoped rings (§2 A3). Painful, because it is the tracks' consensus hero | A buyer who says "ring" or "fleet" unprompted |
| **K3** | **The $37.8k / $48k / $66k anchor set, for the agency segment** | These are Vendr medians over mid-market procurement — S2's own §7 caveat. An agency running 20 client sites on Webflow pays ~$35/mo workspace + 20 × $15–25 = **$4.0–6.4k/yr**, not $37.8k ([T3](T3-cms-incumbents.md#L122), [T7](T7-buyer-pricing-gtm.md#L87-L88)). Deploying the $48k Lovable median against a $50/mo agency bill invites the buyer to correct us with their own invoice | Enterprise deals where we have actually seen the contract |
| **K4** | **The IT-review answer "the model writes data, not code"** | Answers UI injection; the incidents are data exposure and scoping ([T6](T6-governance-trust.md#L73-L80)). An AppSec reviewer will hear the wrong-risk answer (§2 A8) | Evidence that reviewers score injection above scoping. They do not |
| **K5** | **F1's disjunction and F2's non-existent price** | F1 passes on a *capacity* failure, which is Lovable's pitch, not ours; F2 tests $499, a price absent from the ladder (§2 A1, A11). A falsifier that cannot fail is a slide | Rewriting both as numbers with dates and prices |
| **K6** | **Franchise/multi-location as a *priced* step 2** | Zero verified per-location price in two passes ([T7](T7-buyer-pricing-gtm.md#L71), [T7](T7-buyer-pricing-gtm.md#L370)); 3–9 month cycle; needs the reference we do not have; Wix Enterprise and Vendasta already tell the story ([T4](T4-commerce-whitelabel.md#L165-L166)) | One franchisor paying centrally at a published per-location price; or an FDD showing a technology line item |
| **K7** | **Orphaned-platform migration as a wedge** | The apps cannot be exported — Bubble blocks JSON export and agency apps cannot go live ([T4](T4-commerce-whitelabel.md#L214)) — so "migration" means rebuild, for a buyer whose replacement is $16–25/mo. The dated urgency is real; the willingness to pay is not evidenced | A fixed-fee migration service, sold as services revenue |
| **K8** | **A2UI version-normalisation as a company** | Explicit 12–18 month expiry; the holdouts are Google's own properties, so Google controls the closing date ([T5](T5-genui-standards.md#L152)) | A paid support contract at best |
| **K9** | **Leading with breadth** (commerce + collab + analytics + eval in one demo) | Every row has a cheaper specialist (§3.2); breadth raises our audit surface and lowers depth per row (§3.3); six customer-facing P0s are already late | Never as a pitch. Keep as internal leverage |
| **K10** | **S2's F5 as written** | It watches Lovable/Base44/Webflow for a provisioning API that already exists at Vercel and Cloudflare (§4.2). Re-point it, or it will certify a closing window as open | A falsifier list that includes the hosts |
| **K11** | **The `$99` tier** (concur) and **per-seat agency pricing** | T7's arithmetic is sound ([T7](T7-buyer-pricing-gtm.md#L236-L247)); a $99 list cannot survive a 25% partner discount and a rebill | Nothing |

**What is left standing after the kill list:** one primary candidate — **OEM/vertical SaaS with a compliance obligation it
cannot delegate**, one buyer who is also the signer, an alternative that is 4–8 weeks of their engineers' time, and a price
anchored to their infrastructure spend; one demoted hypothesis (agency, pending A1 and A10 green); one hedge (OSS the spec
export for distribution, monetise nothing until a buyer pulls); and one structural warning (the wedge inversion). That is
deliberately a smaller company than R1.

---

## 7. The uncomfortable questions the founder must answer before writing code

Answer these on one page, dated, before the next line of product code. Each has the answer that should stop the build.

1. **Who, by name, has *asked* for this?** Not "would pay" — asked. Seven tracks and one synthesis produced ~2,400 lines
   of competitor analysis and **zero** buyer conversations (T3 and T7 §F8 both say so explicitly).
   *Stops the build if:* the answer is a persona.
2. **Can we put one client domain live, with an observed rollback, this week?** Four P0 items stand between us and that
   sentence ([roadmap P0](../../2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md#L206-L213)).
   *Stops the build if:* no — because then the 11-week plan is really six months.
3. **What did the last person who needed this do instead, and what did it cost?** If the answer is "separate Vercel
   projects and a spreadsheet", note that Vercel *documents* that architecture as first-class
   ([docs](https://vercel.com/docs/platforms)).
   *Stops the build if:* the alternative is cheap, documented, and already working.
4. **What annual figure makes moving 20 client sites worth it — and who signs it?** At $994/mo the delta is $104–488 and
   the migration is the dominant cost; at any figure that justifies migration, we are too expensive (§2 A5).
   *Stops the build if:* the two answers cannot both be true.
5. **Have we ever run 30 real tenants? What is minutes-to-provision, and the blast radius of one bad release across 30?**
   *Stops the build if:* provisioning is manual or blast radius is unbounded.
6. **Does an agency actually want a discoverable record of its own approvals?** An approval trail is evidence, and evidence
   can be used against the party that kept it (§2 A4).
   *Stops the build if:* several say they would rather not create it.
7. **Which of our claims answers an IT reviewer's real concern — catalogue injection, or data scoping?** (§2 A8.)
   *Stops the build if:* we have been rehearsing the wrong answer — because we have (§5.3 of S2).
8. **What do we say when the buyer says "Lovable Business is $50 and includes SSO, audit logs, publish approval, scanning,
   and a trust center per app"?** Our honest answer today is "we host your server". Twenty times the price is not an answer.
   *Stops the build if:* the only remaining differentiator is invisible in a 30-minute demo.
9. **Which four of our ten domains would we delete to be excellent at one?** If "none", we are a portfolio, not a
   company — and a portfolio of ten with 1–3 people loses every row (§3.3).
   *Stops the build if:* we cannot name four.
10. **What is the number that makes us stop, written before the first call?** e.g. "<3 of 10 produce a questionnaire",
    ">1 week to one live domain", "<40% of the release surface reproduced by a 5-day Vercel spike".
    *Stops the build if:* we will not commit it in advance.
11. **Do we have the right to say "audit-ready" when the integrity hash is a column nothing writes?** Repo-verified today
    ([`evidence/schema.ts`](../../../packages/server/src/domains/evidence/schema.ts#L29)).
    *Stops the build if:* the pitch is ahead of the code. It is.
12. **Who buys us, and for what, if the wedge is a Vercel feature?** OpenAI already bought the largest control-plane slot
    (Statsig, $1.1B); pre-revenue, the most likely outcome of an entry Vercel can absorb is an acquihire (§5.3).
    *Stops the build if:* the only exit is the company that already publishes our reference architecture.
13. **Is this a company or a very good reference implementation of Vercel's platform documentation?** Blunt on purpose:
    our architecture matches that document closely because it is the correct architecture.
    *Stops the build if:* we cannot state the thing the document cannot say — who is accountable, to whom, with what
    evidence, and who pays when it is wrong.

---

## 8. Steelman, surviving conditions, and what would change my mind

**The strongest version of R1, in one sentence:** *every platform now generates software, and none of them will accept
responsibility for what their output does inside a customer's own estate, because their security posture explicitly
disclaims that estate (Lovable's FAQ, [T6](T6-governance-trust.md#L151)) — that gap is structural, permanent, and outside
every incumbent's product boundary.* That insight is not refuted by anything I found, and S2's positioning work is the
best expression of it in the corpus.

What I do refute is the claim that a 1–3 person team can monetise it **this year, from this position, at this price,
without becoming the host it competes with.**

**Three conditions under which R1 survives.** All testable in four weeks; none requires product code:

1. **Deliverability.** One real client domain live with an observed rollback in ≤1 week (A10). Today: no domain has been
   put live through this stack; four P0 items are open.
2. **Demand, documented.** ≥3 of 10 agencies produce a real client questionnaire *and* name a lost deal (A1), and ≥2 of 5
   name a client and a price ≥$799 with a start date (A6).
3. **Substitution.** A 5-day Vercel-for-Platforms spike reproduces <40% of the tenant+release surface (A2), and a 5-day
   30-tenant run on our stack shows the manual work is substantial (A7).

**If all three go green,** I would defend S2's agency wedge with two changes: sell **only the Operator tier** for two
quarters (K1), and lead with **data scoping plus the client-facing record**, not rings (K2, K4). **If any goes red,** the
correct decision is to stop selling the platform: either publish the spec layer as OSS for distribution and monetise
nothing until a buyer pulls, or keep the codebase as an excellent internal commerce platform and stop calling it a
market entry.

**What would change my mind fastest:** one agency producing a real questionnaire with a governance line item, *and* a
5-day Vercel spike taking longer than a week. That pair would make R1 credible in a way 2,400 lines of competitor pricing
never will.

---

## 9. Limits of this pass

- **No buyer evidence exists anywhere in the corpus**, and I cannot create any. Every demand claim in R1 remains an
  inference, including those I grade "high" — high refers to the *price* evidence, never to willingness to pay.
- **`web_search` was hard down** (429, ~23.7 h). I could not check: whether Lovable or Base44 now expose a
  provisioning/tenant API (T1's open question 1 — the most decision-relevant unknown left); Vercel's or Cloudflare's
  *prices* for Platforms/Workers for Platforms; whether any vendor already demos fleet-scoped rings. Each is one page-read
  away when search returns.
- **Five page reads, no synthesis layer.** I read raw text, so content below the fold may be missed — notably plan limits
  on number of projects on [vercel.com/docs/platforms](https://vercel.com/docs/platforms). Vercel's Pro limitation to
  *one* project for rolling releases materially weakens, but does not reverse, eraser E1.
- **Track limitations carried forward:** T1's three blocked vendors (Webflow, Wix Studio, GoDaddy Airo); T3's missing
  Wix/Acquia pricing and missing agency research; T4's pass-1 carry-overs for Bubble/Softr/Glide; T5's unresolved
  Gemini-Enterprise-catalogue question (load-bearing for "one catalogue, many surfaces"); T6's in-repo claims, which I
  re-verified in code rather than trusting.
- **One correction to T6:** its platform table calls the audit half "design-only" (correct) but implies the release gate is
  also design-level. It is not — release control, tenant registry and an eval gate are implemented with tests (§3.4). This
  *strengthens* my §3.4 argument (built = commoditised) rather than weakening it.
- **I did not read** `docs/2026-11-07/RELEASE-*` or `RFC-RELEASE-GATE.md` directly. I verified their subject matter in code,
  which is a stronger test of existence and a narrower one — I did not assess design intent or migration-policy correctness.
- **I did not edit** the canonical doc, any track file, or S2. `S2-gtm-pricing.md` appeared mid-pass; I read it in full and
  re-pointed this document at it. If S2 changes after this file is written, §1's restatement and the C1–C6 spine need
  re-pointing; §3–§8 survive.

---

## 10. Ten lines of decision-relevant conclusions

1. **R1 has no demand evidence.** ~2,400 lines of verified competitor pricing, zero buyer conversations; T3 and T7 say so
   themselves, and S2's own §7 repeats the caveat without applying it.
2. **The release substrate is now a hosting feature.** Vercel ships per-tenant isolated projects via SDK *and* rolling
   releases with a stage-approval endpoint and rollback on Pro; Cloudflare ships percentage rollout, version affinity and
   per-version attribution free, updated 2026-11-12.
3. **"No fleet-scoped rings" survives — but only as a thin policy layer over two vendors' deployment APIs**, i.e. exactly
   the thing Vercel ships in a quarter (eraser E1), and it is now the *only* tier justification S2 has left.
4. **The wedge inverts:** only the party that deploys can attest what was deployed, so the T6 record forces us to compete
   with Vercel/Cloudflare on infrastructure. R1 markets the record as a bolt-on and the motion as bolt-on; both cannot hold.
5. **Our moat claim and our code are anti-correlated:** release control, tenant registry and an eval gate are implemented;
   the integrity hash and export — the only defensible half — are not (repo-verified 2026-11-20).
6. **The ladder's delta is too small to justify migration and too small to fund the company:** +$104–488/mo vs Duda/Kinsta,
   $11.9k ACV, ~84 agencies and ~1,700 site migrations for $1M ARR, with no self-serve billing.
7. **The 11-week plan has no engineering in it:** custom domains, SSL, deployment verification and real webhooks are open
   P0 items; test one domain + rollback in one week before believing any date.
8. **S2's IT-review answer targets the wrong risk** (UI injection vs data scoping) and its price anchors are mid-market
   procurement medians applied to agencies whose actual spend is $4–9k/yr — delete both from the agency kit.
9. **Kill: four tiers, rings-as-headline, the $48k anchor, F1's disjunction, F2's $499, F5's wrong four companies.** Keep:
   Operator only, tenant isolation, data scoping, the export — and ship the export before the first security review.
10. **Run three experiments before writing code:** one live client domain with an observed rollback (1 wk); 10 agency calls
    asking for a *document* (2 wks); one 5-day Vercel-for-Platforms spike against one 5-day 30-tenant run (2 wks). If they
    go red, stop calling it a market entry.
