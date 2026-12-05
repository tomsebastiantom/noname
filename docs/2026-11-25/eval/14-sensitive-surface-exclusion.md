> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# 14 — Excluding sensitive pages: necessary, not sufficient

**Date:** 2026-11-26 · **Question:** "If we don't allow code on sensitive pages — login, credit card — there is no risk,
right? Shopify and other stores do the same, right?"

**Short answer:** the instinct is right and it is exactly what Shopify does — but the mechanism is **a separate origin**,
not "we don't render the pack on that page". Page-level exclusion alone is bypassable; origin-level exclusion is not.
So the claim should be **bounded risk**, not no risk.

---

## 1. What Shopify actually does (verified)

Shopify's protection is not a rule that says "no app JS on checkout". It is **a different origin**:

| Surface | Origin | Third-party code | Card data |
|---|---|---|---|
| Storefront (theme) | `shop.myshopify.com` / merchant domain | Reviewed **app embeds** allowed | never |
| Checkout | **`checkout.shopify.com`** (its own origin) | **closed** — only sandboxed Checkout UI Extensions | never in the page |
| Payments | Shopify Payments / PSP | none | PSP iframe |
| Pixels | strict sandbox, no DOM | narrow API object | none |

Two things make that work:

1. **Origin separation.** Storefront JS literally cannot read checkout's DOM or cookies — the browser forbids it.
2. **A closed surface.** Checkout accepts only Shopify-hosted, sandboxed extensions (no page HTML, no payment data,
   limited components, 64 KB). There is no switch that lets a merchant add arbitrary JS there.

And even then, Shopify does not claim "no risk": the reviewed app embed on the storefront remains a known surface, which
is why Web Pixels exists and why checkout was moved to its own origin.

---

## 2. Why page-level exclusion alone is not enough

If login and checkout live on the **same origin** as the storefront, a pack that runs on a product page can still reach
them indirectly:

| Attack | How page exclusion fails |
|---|---|
| **Service worker persistence** | A pack registers a service worker scoped to `/`. It survives navigation and can intercept the *next* page — including login and checkout — even though the pack is "not loaded" there |
| **Token replay** | The pack reads the session token on an allowed page (localStorage, readable cookie), then calls the checkout API directly with it. The page it runs on does not matter |
| **UI redressing / phishing** | The pack draws a fake login form or a "confirm payment" overlay on a product page. The customer types into it. No sensitive page was touched |
| **Navigation hijack** | The pack rewrites the checkout link or intercepts the click and sends the customer to a look-alike page |
| **Data on allowed pages** | Account, order-history and address pages show PII; excluding only "login" and "card" leaves them exposed |
| **Cached artifacts** | A pack's bundle cached by the CDN or browser can be served on a route you thought was clean |

So "no code on sensitive pages" removes the **highest-value target**, not the **enabling capability**. The enabling
capability is *same-origin authority* — and that is removed by an origin, not by a route check.

---

## 3. The rule that actually holds

> **A sensitive surface must have its own origin, and no third-party code may be loaded on it — enforced by the edge,
> not by the page component.**

Concretely, for noname:

| Surface | Origin | Bundle | Packs | Extra |
|---|---|---|---|---|
| Storefront | `*.store` | storefront bundle only | T0/T2 (+T1 by contract) | CSP, SW scope limited to storefront paths |
| **Checkout / payment** | **`checkout.<domain>`** (separate) | checkout bundle, no pack loader | **none** | card fields in the **PSP iframe** (Stripe Elements-style) |
| **Auth / login** | **`auth.<domain>`** (separate) | auth bundle | **none** | credentials never on the storefront origin |
| Admin | `admin.<domain>` | admin bundle only | **none** | separate from storefront (also fixes the bundle leak in `13`) |

Three enforcement points, in order of strength:

1. **Different origin** — the browser does the enforcement. Non-negotiable for checkout and auth.
2. **The edge does not serve the pack loader** for those templates — the bundle for that surface has no module-federation
   runtime at all, so there is nothing to load.
3. **CSP `script-src` per route** — defence in depth: even a mistaken import cannot fetch a remote chunk.

And the cookie rules that make replay harder: `HttpOnly`, `Secure`, `SameSite=Lax` (or `Strict`), `__Host-` prefix,
scoped to the origin that needs it. **Check the current token storage** — if the session token is in `localStorage` or a
readable cookie, origin separation protects the checkout DOM but not the token.

---

## 4. What remains even after you do all of this

Be honest in the security review; "no risk" is the sentence that gets you in trouble.

| Residual risk | Why it remains | Mitigation |
|---|---|---|
| Phishing / UI deception on storefront | A pack can draw anything on a page it is allowed on | review for T1/T2, clear branding, report button, delisting |
| Cart / price manipulation | That is what `cart:write` means | server-side price authority (already exists), anomaly monitoring |
| PII visible on storefront pages | Address, name, order status appear there | projections + per-page data classes; never full customer record |
| Session replay / keylogging on allowed pages | Same-origin JS sees the DOM | isolated tier (T2) for untrusted UI; T1 only under contract |
| Your own build chain | A compromise of the bundler compromises everything | signing, reproducible builds, review of the bundler (the regex denylist is not it) |

The correct statement to put in the doc and the sales deck: **"A pack cannot reach payment or credentials, and cannot
act as the customer outside the scopes granted to it."** That is true, defensible, and testable. "No risk" is none of
those.

---

## 5. So: is your idea right?

**Yes, with one correction and one addition.**

- ✅ **Right:** exclude packs from login, checkout, payment and admin. Shopify does exactly this, and it is the single
  highest-value control.
- 🔧 **Correction:** implement it as **separate origins + no pack loader in that bundle**, not as a conditional render.
  Otherwise service workers, token replay and phishing route around it.
- ➕ **Addition:** combine with the pack gateway (`13` §A) so the residual authority on allowed pages is scoped, and
  with projections so the data visible there is minimal.

That combination is what lets you say, truthfully: *"your customers' payment details and credentials are never exposed
to partner code."* That is a strong claim a buyer can verify — and it does not require a sandbox on the storefront to be
true.

---

## 6. Setting the origins up: what the browser enforces, and what it does not

**Yes, this is easy here — the platform is already host-routed.** The edge already derives the tenant from the hostname:
`storeSlugFromHost(host)` (`packages/workers/src/resolve-slug.ts:56-59`), so `yogastore.example.com` already resolves a
tenant. Reserved subdomains (`auth.`, `checkout.`, `admin.`) are a routing-table change, not an architecture change.

### What the browser actually enforces

| Mechanism | Enforced by | Consequence |
|---|---|---|
| Same-origin policy | Browser | `checkout.` cannot read `shop.`'s DOM, `sessionStorage`, `localStorage`, or fetch its API without CORS |
| CORS | Browser + your headers | Cross-origin API calls need an explicit allowlist; credentials are not sent unless both sides opt in |
| Service-worker scope | Browser | A worker registered on `shop.` **cannot** intercept `checkout.` navigations — this closes the persistence attack from §2 |
| Cookie scoping | Browser | A host-only cookie is sent only to its own host |
| CSP | Browser + your header | Blocks script loads you did not allow, per origin |

**What the browser does not enforce:** that your checkout bundle contains no pack loader. That is your build and edge
decision — the browser only enforces the *consequence* (no cross-origin reach).

### The trap: subdomains are different **origins** but the same **site**

`shop.example.com` and `checkout.example.com` are different origins, so DOM/storage/fetch are blocked. But for cookies
they are the **same site**: a cookie set with `Domain=.example.com` is sent to both, and `SameSite=Lax` does not stop
top-level navigation between them.

So the cookie rules are not optional:

- `__Host-` prefix (implies `Secure`, `Path=/`, **no `Domain`**) — host-only, cannot be widened by accident;
- `HttpOnly` — JS cannot read it, so a pack cannot steal it;
- `SameSite=Lax` (or `Strict` where flows allow);
- never `Domain=.example.com` for a session cookie.

### A finding that changes the recommendation

The current client keeps the access token in **`sessionStorage`** (`packages/client/src/auth/session.ts:1,21,50`), copied
from a dev cookie (`:108-114`), and the server sets **no cookies at all** (no `Set-Cookie` anywhere in `packages/server/src`).

That has two consequences:

1. **Good:** `sessionStorage` is per-origin, so the origin split already isolates the *checkout* and *auth* sessions from
   storefront code.
2. **Bad:** on the storefront, any same-origin pack can read the visitor's Bearer token and replay it anywhere the API
   accepts it. Origin separation does not fix that — only scoping (`13` §A) or an `HttpOnly` cookie does.

**Recommendation:** move the storefront session to a **host-only, `HttpOnly`, `Secure` cookie** set by the API on that
origin. Then a pack cannot read the token; it can only make requests as the page, which `SameSite` + a CSRF token
constrain. Combined with the origin split, that is a materially stronger position than either alone.

### Effort

| Work | Estimate |
|---|---|
| Reserved subdomains + wildcard TLS + edge route table | 2–4 days |
| Split client builds (storefront / admin / auth / checkout) | 3–5 days |
| `HttpOnly` session cookie per origin (replace sessionStorage token) | 3–5 days |
| CSP per origin, CORS allowlist, postMessage origin checks | 2–4 days |
| **Total** | **~2–3 weeks** |

That is cheaper than one incident, and it is the prerequisite for every pack tier above T0.

---

## Sources

**Verified:** [Shopify — Checkout UI extensions (isolated sandbox, no payment access)](https://shopify.dev/docs/api/checkout-ui-extensions/latest) ·
[Shopify — Web Pixels (strict sandbox)](https://shopify.dev/docs/api/web-pixels-api) ·
[Shopify — protected customer data (redaction)](https://shopify.dev/docs/apps/launch/protected-customer-data) ·
[Figma — plugin sandbox/no DOM](https://www.figma.com/blog/how-we-built-the-figma-plugin-system/)

**In-repo:** `docs/2026-11-25/eval/09-pack-trust-model.md` (tiers), `13-api-separation-and-staged-exposure.md` (gateway,
bundle separation), `packages/client/src/main.tsx:5` (single entry), `packages/client/src/platform/catalog.ts:4,13`
(admin merged in the storefront catalog).
