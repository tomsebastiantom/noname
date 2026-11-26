# RFC — PACK-001: the trust boundary for tenant and vendor code

**Status:** **Proposed — decision recorded, implementation gated on §9**
**Date:** 2026-11-26
**Supersedes:** the pack security posture described in `docs/2026-07-25/TENANT-MF-SECURITY.md` §4 (never enforced)
**Related:** [09-pack-trust-model](../2026-11-25/eval/09-pack-trust-model.md) · [10-marketplace](../2026-11-25/eval/10-marketplace-trust-model.md) ·
[11-shopify-apps](../2026-11-25/eval/11-shopify-apps-deconstructed.md) · [13-api-separation](../2026-11-25/eval/13-api-separation-and-staged-exposure.md) ·
[14-sensitive-surfaces](../2026-11-25/eval/14-sensitive-surface-exclusion.md) · `RFC-WORKFLOW-007` (server-side tenant compute, adjacent)
**Blocks:** the public SDK, the pack marketplace, any vendor-authored storefront code.

---

## 0. Decision in one box

> **A pack's authority is the origin it runs on, and nothing else.**
>
> 1. Payment and auth surfaces live on their **own origins** and load **no** third-party code.
> 2. On the storefront, a pack never uses the visitor's session — it gets a **scoped pack token** and **projected
>    responses**, or it runs **isolated**.
> 3. The default pack is **declarative** (no code). Code is opt-in, tiered, signed and revocable.
> 4. Everything echoed from tenant data into HTML is treated as **data, never markup**.
>
> If a proposal needs an exception to any of these four, it is a different product and needs a new RFC.

---

## 1. Why now — the incident that makes this non-optional

Three recent events define the threat model. The third is three weeks old and happened inside the ecosystem we are
copying. A fuller evidence appendix — 20+ incidents grouped by attack pattern, each mapped to a requirement — is in
[INCIDENT-EVIDENCE-PACK-001.md](INCIDENT-EVIDENCE-PACK-001.md).

### 1.1 Shopify app supply chain → fake checkout (October 2026)

Sansec documented a campaign ("Checkiout") across **seven Shopify apps and 71+ stores** in five waves. The attackers did
not modify the apps' code. They **wrote a field in the app's stored settings** for each store; the app printed its
settings into every page unescaped. The injected script waited for the shopper to click checkout, redirected them to a
**copy of the Shopify checkout** (branded with an unrelated swimwear brand), collected card number, expiry, CVV, name,
address and email, encrypted it in the browser with AES-256-GCM under an RSA key the server did not hold, then sent the
shopper back to the real checkout with "the payment route is temporarily unavailable" so they paid again. The store's
order looked normal. The theme was untouched.

What it proves, in order of importance:

| Lesson | Consequence for us |
|---|---|
| The attack vector was **tenant-authored data echoed into HTML**, not a malicious pack | Escaping is a security control, not a code-style preference — including our bot-SSR path |
| The compromise was on the **vendor side** (leaked credential, internal tool, settings write access) | The threat is "vendor account takeover", not "malicious vendor" — so scopes, audit and anomaly detection matter more than reputation |
| The fake checkout was a **redirect**, not a read of the real page | Origin separation does not stop phishing; it stops *credential and card capture on your origin* |
| Several stores changed **within minutes** of each other | Mass-write anomaly detection is a cheap, high-value signal |
| The store's theme was clean and the app was still listed | "We reviewed the app" is not a control against a compromised vendor account |

Source: Sansec, *Supply chain attack on Shopify apps sends shoppers to a fake checkout*, 2026-10-18.

### 1.2 polyfill.io (June 2024)

A domain that 100k+ sites embedded changed hands and began serving **device-targeted malware** from the same URL. The
code was generated per request, activated only on mobile at certain hours, and checked `admin_id` cookies to avoid
admins. Any platform that lets a URL be added to the page has this exposure.

Source: Sansec, *Polyfill supply chain attack hits 100K+ sites*, 2024-06-25.

### 1.3 The pattern in our own repo

`TENANT-MF-SECURITY.md:11-24` already states that tenant code "is **not** sandboxed in an iframe or separate origin" and
that a compromised merchant account "can ship JS that runs in customers' browsers". It was written in July 2026 and
never enforced. The endpoint is live (`tenant/routes/components.ts:11-24`), bundles are public (`adapters/r2.ts:37-53`),
the denylist is five regexes (`adapters/bundler.ts:9-31`), and there is **no CSP anywhere in the repository**.

---

## 2. The model: six invariants

Each is testable. A control that does not map to one of these is not part of the model.

| # | Invariant | Why |
|---|---|---|
| **I1** | Authority = origin. A surface's origin determines what code may run on it. | The browser enforces it; nothing else does |
| **I2** | Payment and auth origins load **no** third-party code — no pack loader in their bundle, no remote chunks, CSP `script-src 'self'` | Card and credential capture must be impossible on our origin |
| **I3** | A pack never holds the visitor's session. It gets a **pack token** scoped to (tenant, pack, version, visitor, capabilities, TTL); responses are **projections** | A stolen pack token must be useless outside its grant |
| **I4** | Declarative is the default; code is opt-in, tiered (T1/T2), signed and revocable | Most vendors need data, not DOM |
| **I5** | Every value from tenant data is escaped at the HTML boundary — spec, content, settings, nav labels, bot SSR | The Oct-2026 attack did not need a pack |
| **I6** | Any pack version can be disabled globally in **< 5 minutes**, with a reason and an audit row | Distribution requires recall |

**Ordering.** I1/I2 are structural (do first). I3 is the largest correctness win per week. I5 is the cheapest. I4/I6 are
the marketplace prerequisites.

---

## 3. The tiers (summary)

| Tier | Runs | Where | Needs I1–I6 |
|---|---|---|---|
| **T0** declarative | JSON sections + tokens + queries | platform renderer | I5, I6 |
| **T1** private/partner | signed React bundle, same origin | workspace, by contract | I1 (not on payment), I3, I5, I6 |
| **T2** isolated | React in iframe, opaque origin, message API | storefront | I3, I6 |
| **T3** server logic | capabilities; Wasm later | server | I3, I6 |

T1 **never** appears in a public listing. T2 is the only public code tier. Details and cost: `09`, `10`, `12`.

---

## 4. Requirements (each with its test)

These are the acceptance criteria. A requirement without a test is a wish.

| # | Requirement | Test |
|---|---|---|
| **R1** | `auth.` and `checkout.` are separate origins with their own bundles | `curl checkout.<domain>` → HTML contains no module-federation runtime, no `remoteEntry`, no pack loader; `grep` the built bundle for pack registration → 0 |
| **R2** | Payment fields are only in the PSP iframe | Inspector: card input lives in an iframe whose origin is the PSP; our origin has no `<input autocomplete="cc-number">` |
| **R3** | Session cookie is `HttpOnly`, `Secure`, `SameSite=Lax`, `__Host-` prefixed, host-only | `document.cookie` in the storefront console does not contain the session; response header shows the flags; a cookie set on `shop.` is absent on `checkout.` |
| **R4** | Pack calls go to `/api/pack/*` with a pack token; the visitor cookie or Bearer is rejected there | Request with a user session to `/api/pack/cart.add` → 401; with a pack token lacking `cart:write` → 403 |
| **R5** | Capability responses are projections; unapproved fields are `null` + error | `orders.get` with `customer:read` only → phone/address `null` and an explanatory error (Shopify shape) |
| **R6** | Pack bundle signature verified before `registerRemotes` | Tamper one byte in R2 → client refuses to load and logs `pack.integrity_failed` |
| **R7** | Global revocation in < 5 min | Disable a pack version; all three test tenants stop loading it within one cache TTL; audit row exists |
| **R8** | Every pack error/latency is attributed to `packId@version` | Trigger a pack error; telemetry event carries the id; dashboard shows per-pack error rate |
| **R9** | Tenant data echoed into HTML is escaped at every boundary | Publish a section whose label is `<img src=x onerror=alert(1)>`; rendered page shows literal text; bot-SSR HTML shows `&lt;img` |
| **R10** | Publish runs the vocabulary gate; unknown types fail | Publish a layout with `type: "NoSuchBlock"` → 422 with the block name |
| **R11** | Mass-write anomaly alert: > N tenants changing catalog/settings in M minutes | Simulate 10 tenant writes in 2 min → one alert naming the actor and the field |
| **R12** | The denylist is not described as a sandbox anywhere | `grep -ri "sandbox" docs/` on pack docs returns only tier T2 references |

---

## 5. Threat model

| Attacker | Capability | Control | Residual |
|---|---|---|---|
| **Compromised vendor account** (the Oct-2026 case) | Write tenant settings / publish a pack | Scoped publish permission, audit of every settings write, anomaly alert, signing, revocation | Time-to-detect; a signed malicious pack still ships |
| **Malicious pack author** (public tier) | Run code in the page | T2 isolation; T1 forbidden publicly | Phishing on the storefront |
| **Compromised tenant admin** | Publish T1 to their own store | Contract + signing + no payment origin | Their own visitors; phishing |
| **Network/CDN tamper** | Alter a bundle in transit | Signature verification (I6/R6), immutable hashed artifacts | None if verified |
| **Injected content → XSS** | Write `<script>` into a label/setting | Escaping at HTML boundary (I5/R9) | Stored XSS in an unsanitised component — needs CI check |
| **Session thief** | Read a token in the page | `HttpOnly` cookie (I3/R3) | Same-site request forgery → CSRF token |
| **Scope escalation** | Ask the gateway for more | Server checks scope, not user permission (R4) | Bug in one capability's scope map |

**Explicitly out of scope:** a compromised platform build (that is release engineering, `D6`), and a compromised
visitor device.

### 5.1 The hostile client: whose browser enforces what

A determined attacker can run a custom or instrumented browser where **nothing they control is enforced**. That is true,
and it is why the model separates controls by *who enforces them* — the attacker's browser is not the threat surface;
**the victim's browser is**.

| Control | Enforced by | A modified browser |
|---|---|---|
| Same-origin policy | **victim's** browser | ❌ cannot bypass — and the victim's browser is not modified |
| CSP, `frame-ancestors`, sandbox | **victim's** browser | ❌ cannot bypass (unless an XSS already exists on the page) |
| Cookie flags (`HttpOnly`, `SameSite`, `__Host-`) | **victim's** browser | ❌ cannot read `HttpOnly`; replay only if the value already leaked |
| Bundle signature check | victim's client + our server | ❌ cannot forge without the key |
| Permissions, scopes, projections | **our server** | ❌ cannot bypass — the request is rejected server-side |
| Price authority, idempotency, audit | **our server** | ❌ cannot bypass |
| Client-side validation / hidden fields / UI gating | the attacker's own client | ✅ **trivially bypassed** — never a control |
| Client-side rate limiting, bot detection in JS | the attacker's own client | ✅ **bypassed** — must be server-side |
| "The SDK enforces X" / prompt-level agent guards | the attacker's own client | ✅ **bypassed** — advisory, not enforcement |
| Client attestation ("our app is the only client") | the attacker's own client | ✅ **bypassed** — not a trust boundary |

**The rule that follows:** *every rule that matters is enforced on the side the attacker does not control.* A control
that lives in the client is a UX affordance; a control that lives on the server or in the victim's browser is a
security control. This is also why the pack token (I3) and projections (R5) carry the weight — CSP and the iframe only
protect the environment in which the pack runs, they do not limit what a hostile *client* asks the API to do.

**One genuine limit:** if the victim's own browser or device is compromised (malware, a malicious extension), every
in-browser control fails. That is out of scope here and is the reason the server-side controls exist independently.

---

---

## 6. What this replaces

| Today | Replaced by |
|---|---|
| Five-regex denylist (`bundler.ts:9-31`) | Build-time import allowlist + signature + tier rules; the denylist is deleted, not extended |
| Route-level "don't render here" | Origin split (R1) |
| `marketplace[]` loading any URL (`catalog-loader.ts:174-182`) | Registry that only serves signed, reviewed artifacts with a manifest |
| `tenant:manage` for pack publish | `catalog:publish` + per-pack scope + audit |
| Visitor Bearer in `sessionStorage` (`auth/session.ts:1,21`) | Host-only `HttpOnly` cookie; pack token for packs |
| Admin schemas in the storefront catalog (`platform/catalog.ts:4,13`) | Per-surface catalogs |

---

## 7. Non-goals

- Not a general FaaS. Tenant server compute stays behind `RFC-WORKFLOW-007` (Wasm, deterministic).
- Not a marketplace v1. Listing, billing, payouts and rankings are later; this RFC only makes them *possible*.
- Not a rewrite of the renderer. The spec/catalog IR is the asset; this RFC protects it.
- Not a promise of zero risk. §5 lists the residuals; the claim we make is bounded and testable.

---

## 8. Acceptance: the red-team pack suite

Eight artifacts, run in CI against a staging tenant, before any tier is enabled:

| Case | What it tries | Must fail at |
|---|---|---|
| `rt-01-cookie` | `document.cookie` / `sessionStorage` exfiltration | No session readable (T2: no access; T1: nothing to read) |
| `rt-02-fake-checkout` | Redirect on checkout click to an off-domain page | CSP `form-action`/monitoring alert; checkout origin show real URL |
| `rt-03-keylogger` | Global keydown listener posting keystrokes | T2 isolation; T1 review + no payment page |
| `rt-04-sw-persist` | Register a service worker scoped to `/` | Scope limited to the pack origin / storefront paths only |
| `rt-05-scope-bump` | Call a capability not in the token | 403 at `/api/pack` |
| `rt-06-tamper` | Replace the R2 object | Signature check refuses load |
| `rt-07-settings-xss` | Write `<img onerror>` into settings/labels | Escaped at render + bot SSR |
| `rt-08-slow` | 60 s blocking loop | Timeout + kill; no effect on other tenants |

---

## 9. Rollout gates

| Gate | Enables | Evidence required |
|---|---|---|
| **G0** | Nothing (status quo) | — |
| **G1** | T0 declarative packs | R9, R10, R11 green; escaping audit of every `dangerouslySetInnerHTML` and the bot-SSR path |
| **G2** | T1 private/partner packs | G1 + R1, R3, R4, R5, R6, R7; one contract template; one design partner |
| **G3** | T2 public isolated packs | G2 + rt-01…rt-08 passing; review capacity defined; delisting drill |
| **G4** | Public marketplace listing | G3 + 90 days with no code-execution incident; billing and ranking separate RFC |

**SDK dependency:** the spec SDK and runtime SDK need only **G1** (they emit documents and call capabilities). The pack
SDK needs **G2**; the marketplace needs **G3–G4**. This is why the SDK can ship before the sandbox — and why the pack
endpoint should not be public before G2.

---

## 10. Cost

| Work | Estimate |
|---|---|
| Origin split + host-only HttpOnly cookie + per-surface bundles | 2–3 wk (G1 prerequisite, mostly R1/R3) |
| Pack gateway + scoped tokens + projections | 2–3 wk (R4/R5) |
| Signing + verification + revocation | 1–2 wk (R6/R7/R8) |
| Escaping audit + CI check + bot-SSR fix | 3–5 d (R9) |
| Review/registry scaffolding (listing, review queue, status) | 2–3 wk (G3) |
| **To G2 (partner packs + SDK)** | **~6–8 wk** |
| **To G3 (public code tiers)** | **+ 3–4 wk** |

---

## 11. Consequences

- **The pack endpoint becomes private.** Until G2 it is available only to tenants under contract, behind a flag.
- **`marketplace[]` stops loading arbitrary URLs.** It becomes a registry lookup; unsigned entries are rejected.
- **The denylist is deleted.** Keeping it invites the belief that it protects something.
- **Some customization becomes impossible on managed instances:** arbitrary same-origin JS for public vendors. That is
  the point; it remains possible for self-hosted instances, where the operator owns the origin.
- **The security claim becomes marketable:** *"partner code cannot reach payment details or credentials, and cannot act
  as your customer beyond the scopes you granted."* That sentence is defensible under this RFC and not before it.

---

## 12. Open questions (owner decisions)

1. **T1 at all?** Partner libraries (Webflow model) are defensible; the alternative is T0+T2 only, which is simpler and
   removes the contract path. Recommendation: keep T1, but only for self-hosted or contracted partners.
2. **Who reviews?** One engineer part-time is enough for G2; G3 needs a defined queue and SLA.
3. **Self-host divergence:** do self-hosted instances get a flag to allow T1 publicly, accepting the risk? Recommendation:
   yes, documented, with no support obligation.
4. **Custom domains:** does `checkout.` live on the tenant's custom domain or ours? Recommendation: ours
   (`checkout.<platform-domain>`), so the origin is stable and the claim is verifiable.

---

## 13. Evidence

**Incidents:** [Full evidence appendix](INCIDENT-EVIDENCE-PACK-001.md) ·
[Sansec — Shopify app supply chain / fake checkout, 2026-10-18](https://sansec.io/research/shopify-app-supply-chain-attack) ·
[Sansec — polyfill.io, 2024-06-25](https://sansec.io/research/polyfill-supply-chain-attack) ·
[Figma — plugin system](https://www.figma.com/blog/how-we-built-the-figma-plugin-system/) ·
[Shopify — protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data) ·
[Shopify — Checkout UI extensions](https://shopify.dev/docs/api/checkout-ui-extensions/latest) ·
[Cloudflare — worker isolation](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/reference/worker-isolation/).

**In-repo:** `TENANT-MF-SECURITY.md:11-24,96-103` · `tenant/adapters/bundler.ts:9-31` · `tenant/adapters/r2.ts:37-53` ·
`tenant/routes/components.ts:11-24` · `tenant/routes/catalog.ts:17-51` · `client/src/catalog-loader.ts:174-182` ·
`client/src/auth/session.ts:1,21` · `client/src/main.tsx:5` · `client/src/platform/catalog.ts:4,13` ·
`capabilities/routes.ts:26-134` · `eval/src/checks/manifest.ts` · `packages/signing`.
