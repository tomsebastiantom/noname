> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# 11 — How Shopify apps actually work (and which parts to copy)

**Date:** 2026-11-26 · **Question:** "There are Shopify apps, right? How do they do this right?"

**Short answer:** Shopify does not solve this with one sandbox. It solves it with **five separate mechanisms**, each
narrowing a different surface: scoped API tokens, server-side **redaction** of unapproved customer fields, a
**sandboxed checkout**, **sandboxed pixels**, and **Wasm functions**. The storefront still allows third-party JS — but
only as an **opt-in, reviewed app embed**, and that is the one residual risk they are actively shrinking.

**Correction to §2 of the marketplace note:** it is too strong to say "no partner JS on the storefront". Shopify's
model is *bounded* partner JS, not zero — and the difference between them and most platforms is that every expansion
of the surface is explicit, reviewed and removable.

---

## 1. The five mechanisms (they are not one thing)

| # | Mechanism | What it actually is | What it protects |
|---|---|---|---|
| 1 | **Scoped access tokens** | App gets a per-store token; every API field names the scope that grants it; merchant approves scopes at install; `X-Shopify-Access-Token` on every call | The data boundary: an app can only read/write what the merchant granted |
| 2 | **Protected customer data levels** | Level 0/1/2; public apps must apply and pass a data-protection review; **unapproved fields are redacted server-side** and returned with an explanatory error | PII: even a buggy app cannot get a phone number it was not approved for |
| 3 | **Checkout UI extensions** | Run in an **isolated sandbox**, separate from the checkout page and other extensions; no access to payment data or the page's HTML/assets; only Shopify's web components + target APIs; capabilities declared (`api_access`, `network_access`, `collect_buyer_consent`, `block_progress`); 64 KB cap | The highest-value page in commerce: checkout |
| 4 | **Web Pixels** | App pixels run in a **strict sandbox**, custom pixels in a **lax** one; the API object exposes only `analytics`, `browser` (cookie/localStorage/sessionStorage via async top-frame calls), `init` (a snapshot of cart/customer), `settings` — **not the DOM** | Tracking: analytics without arbitrary page access |
| 5 | **Functions** | Compiled to **WebAssembly**, JSON in / JSON out, **never invoked by URL**, no network | Backend logic: discounts, payment methods, delivery, validation — deterministic, replayable |

On top of these: OAuth/token exchange, mandatory GDPR webhooks, uninstall revokes the token, App Store review, and
billing through Shopify.

---

## 2. The part people miss: redaction is the enforcement

Mechanism 2 is the most instructive, because it is **not** a policy document — it is a code path.

An app that was approved for `email` but not `phone` calls for both. Shopify returns the email, sets `phoneNumber:
null`, and adds an error: *"This app is not approved to use the phoneNumber field."* The developer does not have to
be honest; the response is redacted regardless.

That is the pattern to copy: **permission is enforced where the data leaves, not where the code runs.** It survives a
compromised vendor, a bug, and a malicious update. Your platform already has the hook for it — capabilities return the
records — but today it returns the whole row and trusts the caller's permission check.

---

## 3. What Shopify still allows (the honest part)

**App embeds / theme app extensions.** A merchant can enable an app embed in their theme, and that app's JS runs on the
storefront origin. This is how reviews, chat, and upsell widgets work. It is the same class of risk as your packs —
with four mitigations you do not have yet:

1. **Opt-in per app, per theme.** The merchant turns it on; it is not silent.
2. **Review before listing.** Public apps go through Shopify's review; misleading or abusive behaviour is a delisting.
3. **A migration path away from raw JS.** Web Pixels exists precisely to replace "dump a script in the page" for
   tracking — sandboxed, event-driven, no DOM.
4. **Checkout is closed.** The most sensitive page does **not** accept merchant or app JS; it accepts sandboxed
   extensions only.

So Shopify's position is: *the storefront tolerates reviewed, opt-in app JS; the checkout does not; the data layer is
scoped and redacted.* That is a deliberate, tiered posture — not an accident, and not zero trust.

---

## 4. Mapping to noname

| Shopify | noname today | Gap |
|---|---|---|
| Scoped token per store | JWT per user; `tenant:manage` for packs | **No app credential, no scopes** — SDK blocker #1 |
| Field-level redaction | Capabilities check permission, then return the record | **No field projection / redaction** |
| Sandboxed checkout UI | Nothing — packs run same-origin in the page | **No isolation**; checkout uses the same origin |
| Web Pixels strict sandbox | `@noname/browser-sdk` posts to public ingest | Analytics is a controlled API already — good |
| Wasm functions | `RFC-WORKFLOW-007` (proposed) | Not built; commerce logic is server-side already |
| Review + listing + uninstall | `marketplace[]` field loads any URL | **No review, no signature, no revocation** |
| Merchant opt-in | Tenant manifest enables packs | Consent exists technically, not as a consent screen |

Read the table by column: **the data boundary is half-built** (permissions yes, redaction no), **the execution boundary
is absent** (same-origin), and **the marketplace governance is absent** (no review/signing/revocation). Shopify's five
mechanisms map cleanly onto the tiers in `09`; nothing here requires their scale.

---

## 5. What to copy, in order

1. **Scope the token, not just the route.** An app credential with named scopes (`content:read`, `cart:write`,
   `orders:read`) checked per call — you already have the permission catalogue; expose it to apps.
2. **Redact at the boundary.** Every capability returns a **projection**, not a row. Unapproved fields are `null` plus
   an explanatory error, exactly like Shopify. This is the cheapest high-value control and it needs no sandbox.
3. **Close the checkout equivalent.** Whatever page handles payment and the final order must not accept tenant or
   vendor JS. If you want custom UI there, it is the isolated tier.
4. **Make storefront code opt-in and reviewed** — the app-embed posture: the tenant sees "this pack adds code to your
   storefront", accepts it, and the pack is signed and revocable.
5. **Build the shrink path** — a declarative section format (T0) and an isolated widget host (T2) so that most vendors
   never need storefront JS at all. Web Pixels is Shopify admitting that the embed model is a liability they are
   reducing, not a destination.

**Do not copy:** their review team's size, their OAuth surface, or their dependence on a theme language. You have
something they do not — a JSON catalog as the extension unit — which makes the declarative path far more capable than
Liquid snippets.

---

## 6. Verdict

Shopify "does it right" in the sense that matters: **the default surface is small, every expansion is explicit, and the
data boundary is enforced in code rather than in a contract.** It is not a perfect sandbox, and they know it — the
storefront embed is a known residual risk they are actively migrating away from.

For noname the lesson is narrower and cheaper: **you do not need Shopify's five mechanisms to start. You need two of
them now — scoped app credentials and redaction at the capability boundary — plus one decision: no vendor code on the
checkout-equivalent page.** The sandbox and the marketplace governance can follow in that order.

---

## Sources

- [Shopify — About app authentication](https://shopify.dev/docs/apps/build/authentication-authorization) (tokens, scopes, grants, field-level requirements)
- [Shopify — Work with protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data) (levels, review, redaction)
- [Shopify — Checkout UI extensions](https://shopify.dev/docs/api/checkout-ui-extensions/latest) (isolated sandbox, capabilities, 64 KB)
- [Shopify — Web Pixels API](https://shopify.dev/docs/api/web-pixels-api) (strict vs lax sandbox, controlled API surface)
- [Shopify — About Shopify Functions](https://shopify.dev/docs/apps/build/functions) (Wasm, JSON in/out, never invoked by URL)
- In-repo: `docs/2026-11-25/eval/09-pack-trust-model.md`, `10-marketplace-trust-model.md`,
  `packages/server/src/domains/capabilities/routes.ts:26-134`, `packages/server/src/domains/tenant/ports.ts:15`
