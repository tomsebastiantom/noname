# Evidence appendix — incidents behind RFC-PACK-001

**Date:** 2026-11-26 · **Purpose:** the precedents that justify the trust model, grouped by the *pattern* they prove, each
mapped to the requirement it forces. Use this as the argument in the RFC, the security review and the sales conversation.

**Primary source:** Sansec threat research (ecommerce skimming and supply chain, 2022–2026). Where an incident was read
directly, the exact URL is linked; where it is drawn from Sansec's research index, the index is linked and the detail is
limited to the published headline.

---

## 0. The one that mirrors us: Convertr (October 2026)

A Brazilian ecommerce platform that **runs the stores and checkout of dozens of fashion brands** (R$2bn+ processed) had
a card skimmer appended to **one file on its own analytics server**. Every one of its merchants loaded that tracker on
checkout. From 24 October, card number, expiry, CVV, holder name and **CPF** went to `1x0.is`. The skimmer activated only
on `checkout.convertr` pages, read the payment form and the checkout's own API requests, and was updated within two days
to target Convertr's exact field names.

- **Entry point (suspected):** an unpatched Plausible CE (CVE-2026-8467 — unauthenticated command execution via an
  exposed `/storybook`), fixed in May 2026, still running in October.
- **Blast radius:** one shared asset → every tenant's checkout.
- **Why it matters to us:** this is our exact topology. A single platform-served script (catalog loader, analytics
  tracker, a pack bundle) sits in front of every tenant's visitors. There is no per-tenant containment for a shared file.

→ Forces **I1/I2** (payment origin runs no third-party script) and **I6** (revoke a shared asset in minutes).
[Sansec, 2026-10-26](https://sansec.io/research/convertr-plausible-supply-chain-attack)

---

## 1. Five patterns, and the incidents that prove each

### Pattern A — a shared platform asset is a multi-tenant weapon

| Incident | Date | What happened | What it proves |
|---|---|---|---|
| **Convertr** | 2026-10 | One modified tracker file skimmed every merchant's checkout | Shared assets have no tenancy boundary |
| **Brevo embedded widgets** | 2026-09 | Attackers piggy-backed on embedded Brevo widgets to install WordPress backdoors on customer sites; 100k+ sites reported | A vendor widget is a code path into the *host* platform |
| **Fishpig** (Magento vendor) | 2022-09 | Vendor hacked; malware injected into software shipped to stores; vendor servers taken over | Vendor infrastructure is part of your supply chain |
| **ConnectPOS** | 2026-01 | GitHub secrets exposed on their site for four years — enough to slip code into every install | Credential hygiene at the vendor is a platform risk |
| **MGT Varnish extension** | 2025-12 | An open "remote support" backdoor in a popular cache extension, usable by anyone | Convenience backdoors become attack surface |

→ Forces **I6** (revocation), **R6** (signature), **R11** (mass-write alert), and the rule that a vendor's *account* is
the threat model, not the vendor's *intent*.

### Pattern B — tenant-authored data echoed into HTML is an XSS

| Incident | Date | What happened | What it proves |
|---|---|---|---|
| **Shopify apps / "Checkiout"** | 2026-10 | Attackers wrote a field in each app's **stored settings**; the app printed settings unescaped; shoppers were redirected to a fake checkout, then back to the real one to pay again. 71+ stores, seven apps | No malicious code was needed — only a writable field and an unescaped echo |
| **AVADA Air Reviews** | 2026-10 | Settings printed as JSON inside an inline `<script>` without escaping `</` | The classic JSON-in-script break-out |
| **Color Swatch King** | 2026-10 | A `custom_scripts` field merchants could not edit, written by vendor support | "Merchant cannot edit it" ≠ "attacker cannot" |
| **17TRACK** | 2026-10 | An HTML `onerror` payload in a **navigation menu title** | Every label echoed into markup is a sink |

→ Forces **I5** and **R9** (escaping audit, including bot-SSR), plus **R11**.

### Pattern C — third-party script in the page is a single point of capture

| Incident | Date | What happened | What it proves |
|---|---|---|---|
| **polyfill.io** | 2024-06 | Domain changed hands; 100k+ sites served device-targeted malware from the same URL | Whoever owns the URL owns the page |
| **Stripe metadata skimmer** | 2026-06 | Skimmer stored in a Stripe customer's metadata, fetched and run on checkout pages | Legitimate SaaS can be the payload host |
| **SVG onload overlay** | 2026-04 | Invisible SVG injected a **fake checkout overlay** on 99 stores — no redirect | Overlays defeat "look at the URL bar" |
| **WebRTC skimmer** | 2026-03 | Payload delivered over WebRTC DataChannels, **bypassing CSP and HTTP tooling** | CSP alone is necessary but not sufficient |
| **FunnelKit** | 2026-05 | 40k+ WooCommerce checkouts exposed; attackers injected fake Google Tag Manager scripts | Checkout plugins are a first-class target |

→ Forces **I1** (origin), **R1/R2** (no third-party script on payment), and the decision that CSP is **defence in depth,
not the boundary**.

### Pattern D — an extension vulnerability becomes server takeover

| Incident | Date | What happened | What it proves |
|---|---|---|---|
| **Rootways Authorize.net CIM** | 2026-11 | Apple Pay SSRF (CVSS 9.2) → read server files, reach internal services → store takeover + skimmer | A payment extension is server-side code with your database |
| **PolyShell** | 2026-03 | Unrestricted upload → 471 stores compromised in one hour | Mass exploitation is fast; revocation must be faster |
| **StyleSmuggler / BlockStrap** | 2026 | Unauthenticated RCE in Magento/Adobe Commerce, exploited within days | Patch lag is the attacker's advantage |
| **deepveindrilling CMS block loader** | 2026-10 | Malicious CMS block spread across 953 stores | Content is code when it is rendered unsafely |

→ Forces **I4** (tiers, review) and **R10** (publish gate), and argues for **pipelines that pin and patch**, not
"latest".

### Pattern E — brand impersonation and fake storefronts

| Incident | Date | What happened | What it proves |
|---|---|---|---|
| **GorgonAgora** | 2026-06 | 4,800+ fake `.shop` storefronts on a Medusa.js stack impersonating Starbucks, Ford, Sony, Lego, Disney | The cheapest attack is a copy of your checkout, not your code |

→ Not preventable by us; relevant to **checkout UX signals** (stable origin, branding, no off-domain redirect per
**R2/rt-02**) and to the argument that checkout should live on a domain the buyer recognises.

---

## 2. The compliance argument (do not skip this)

Sansec's March 2025 research note states that **PCI DSS 4.0 (live 1 April 2025) requires CSP for payment pages**, and
that most stores had not enabled CSP *reporting* — a critical part of the requirement. If we host checkout for tenants,
**CSP on the payment pages is not hardening, it is a compliance obligation** — and a platform that ships no CSP is
sitting outside it.

→ Makes **R1/R2** and the CSP work in §6 of RFC-PACK-001 mandatory, not optional.
[Sansec — "You have 2 weeks left to set up CSP for your store"](https://sansec.io/research) (index, 2025-03-17)

Also relevant: Sansec's position piece *"Sorry, client-side security does not work"* (2025-02) — browser-side protection
is routinely bypassed by modern skimmers. It supports the RFC's stance that the boundary must be structural
(origin/token), with CSP as an additional layer.

---

## 3. The shared-asset inventory this forces us to write down

Every item below is a **single file or process that serves every tenant**. Each is a Convertr-shaped risk, and each needs
an owner, a signing story and a revocation drill.

| Shared asset | Where | Today | Required |
|---|---|---|---|
| Tenant catalog bundles (packs) | R2 public | any source, 5-regex check | signed, pinned, revocable |
| Platform client bundle | CDN | one bundle, admin included | split per surface, hashed, SRI |
| Analytics tracker | edge/API | platform-owned, no dedup | pinned, self-hosted, integrity-checked |
| Bot SSR HTML | edge worker | strings from spec → HTML | escaping test (R9) |
| Edge worker | Cloudflare | one deployment for all tenants | staged rollout, rollback |
| ClickHouse ingest | API | shared | per-tenant quotas, rate limits |
| The SDK itself | npm | not published | publish with provenance + pinned deps |

**Rule to adopt:** *any asset served to more than one tenant is a supply-chain asset and appears in this table.* If it is
not in the table, it is not reviewed.

---

## 4. Mapping: incident → requirement

| Incident | Invariant | Requirement | Red-team case |
|---|---|---|---|
| Convertr | I1, I2 | R1, R2 | rt-02, rt-06 |
| Shopify apps (settings echo) | I5 | R9, R11 | rt-07 |
| Color Swatch King (vendor write) | I3, I6 | R7, R11 | rt-05 |
| polyfill.io | I1, I6 | R6, R7 | rt-06 |
| WebRTC skimmer | I1 | R1, R2 | rt-03 |
| FunnelKit / Rootways | I4 | R10 | — |
| ConnectPOS | I6 | R6, R8 | rt-06 |
| GorgonAgora | I2 | R2 | rt-02 |

---

## 5. What to say to a buyer (one paragraph)

> Every incident in this appendix had the same shape: one trusted thing — a tracker file, a settings field, a plugin, a
> vendor account — was changed, and every downstream site paid. We designed for that shape. Partner code never reaches
> the payment page, never holds the customer's session, is signed before it loads, can be switched off in minutes, and
> every value we print into HTML is escaped. That is not a promise; it is a set of tests in CI, and the list of incidents
> above is the reason each one exists.

---

## Sources

**Read directly:** [Convertr / Plausible, 2026-10-26](https://sansec.io/research/convertr-plausible-supply-chain-attack) ·
[Shopify apps / Checkiout, 2026-10-18](https://sansec.io/research/shopify-app-supply-chain-attack) ·
[polyfill.io, 2024-06-25](https://sansec.io/research/polyfill-supply-chain-attack) ·
[Stripe metadata skimmer](https://sansec.io/research/stripe-api-skimmer-infrastructure) ·
[SVG overlay](https://sansec.io/research/svg-onload-magecart-skimmer) ·
[WebRTC skimmer](https://sansec.io/research/webrtc-skimmer) ·
[GorgonAgora](https://sansec.io/research/gorgonagora-fake-storefront-skimming-network) ·
[FunnelKit](https://sansec.io/research/funnelkit-woocommerce-vulnerability-exploited) ·
[Rootways Apple Pay SSRF](https://sansec.io/research/rootways-authorize-net-apple-pay-ssrf) ·
[CMS block loader](https://sansec.io/research/magento-cms-block-loader-deepveindrilling) ·
[Plausible CVE-2026-8467](https://github.com/plausible/analytics/security/advisories/GHSA-mhcv-h7gf-57cf)

**From the research index** (headlines only; verify before quoting externally):
[Sansec Threat Research](https://sansec.io/research) — OptinMonster (2026-06), Brevo (2026-09), PolyShell (2026-03),
StyleSmuggler (2026-09), MGT Varnish (2025-12), Fishpig (2022-09), ConnectPOS (2026-01), PCI/CSP (2025-03),
client-side security (2025-02).
