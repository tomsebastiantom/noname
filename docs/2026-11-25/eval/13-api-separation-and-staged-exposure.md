> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# 13 — Separate the API, stage the exposure — but encrypting internal code is not a boundary

**Date:** 2026-11-26 · **Question:** "Can we separate the API or shared code so packs can't touch internal things, keep
internal code compressed/encrypted, and expose things only once we know it's safe?"

Three claims, three different verdicts:

| Claim | Verdict |
|---|---|
| **A.** Separate the API so shared code only touches what we expose | ✅ **Right — and it is the strongest control you have.** But only if it is enforced at runtime |
| **B.** Compress/encrypt internal code so packs can't read or touch it | ❌ **Not a security control.** Useful for IP, worthless for isolation |
| **C.** Expose things progressively once we know they are safe | ✅ **Right** — but "safe" must be defined per capability, with evidence |

---

## A. Separate the API — yes, and this is the real answer

Today the pack does not use a pack API. It runs **same-origin, with the visitor's cookies**, so it can call any route
the visitor can: content, cart, account. There is no separation to speak of — the pack inherits the session.

The separation you are describing looks like this:

```
pack  ──►  POST /api/pack/<capability>   (Authorization: Pack <token>)
              │
              ├─ token = { tenant, packId, version, visitorRef, scopes[], exp }
              ├─ server checks scopes, NOT the user's permissions
              ├─ server returns a PROJECTION, not the row
              └─ every call logged with packId + version
```

Three properties make it real rather than cosmetic:

1. **The token is the only authority.** If the visitor's cookie still works from inside the pack, the separation is
   decorative. That means the pack origin must not be the session origin — an iframe (T2) — or the install must be
   workspace-trusted (T1) and the cookie `HttpOnly` + `SameSite` so it cannot be read, only replayed. **Replay is still
   enough to act as the visitor**, so for untrusted packs the cookie must not be sent at all: a distinct origin.
2. **Scopes are per capability, not per route.** `content:read`, `cart:write`, `orders:read`. The server checks the
   token's scopes and never falls back to "the user could do it".
3. **The response is a projection.** This is the Shopify lesson from `11`: unapproved fields come back `null` with an
   error. Separation of *authority* without separation of *data* is half a control.

This is the piece that makes every other tier cheaper: a workspace pack (T1) gets a narrow token instead of the whole
session; an isolated widget (T2) gets the same token through the host. One gateway, three transports.

**What it does not fix:** a same-origin pack can still read the DOM, the form fields and `document.cookie` (unless
`HttpOnly`). So "separate API" reduces *what the pack can do*, not *what it can see*. If seeing is the risk, you need
the boundary from `09`, not a better API.

---

## B. "Encrypt or compress internal code" — no

Client-side code cannot be hidden from the client. To run it, the browser must decrypt it, and the key must ship with
it. Anyone with devtools has the plaintext. Minification and obfuscation raise the effort of *reading* the code; they do
not change what it can *reach* — and reach is the entire question.

Worse, treating obfuscation as a boundary creates false confidence: a team that believes the bundle is "encrypted"
stops asking what the code can access.

Where obfuscation is legitimate: protecting your **IP** (proprietary algorithms, commercial logic) from casual copying.
That is a business decision with a business budget. It is not a security control, and it should never appear in a
security review as a mitigation.

**The real version of your instinct** is *code separation*, which is different and is worth doing:

> **Verified finding:** the storefront entry statically imports the admin shell (`packages/client/src/main.tsx:5`) and
> the single platform catalog merges the admin schemas (`packages/client/src/platform/catalog.ts:4,13`). So every
> visitor downloads the admin component and action definitions, and the same bundle serves both surfaces.

That is not a sandbox gap — the code is public either way — but it is:
- **information disclosure**: component names, action names, permission strings, admin routes;
- **bundle weight** on the storefront;
- **a blurred surface**: a pack can enumerate admin capabilities from the catalog it was merged into.

**Fix (days, not weeks):** two entries (storefront / admin), per-surface catalogs, and the edge serving the right shell.
Cheap, real, and it reduces what a pack can discover. Just do not call it a security boundary.

---

## C. Progressive exposure — yes, and here is the ladder

"Expose once we know it's safe" is how every platform matured. The discipline is to stage by **capability**, not by
"release", and to define the evidence that unlocks the next stage.

| Stage | Who | What is exposed | Unlock evidence |
|---|---|---|---|
| **S0** Declarative | everyone | sections, tokens, queries — no code | never gated; it is the default |
| **S1** Read-only partner packs | named design partners, workspace-scoped, signed | `content:read` only | one pen-test pass on the gateway; revocation drill under 5 min |
| **S2** Write scopes | opt-in tenants, per-capability consent | `cart:write`, `forms:submit`, `content:write` | audit trail verified end-to-end; kill switch tested on a live tenant; incident runbook |
| **S3** Public marketplace | anyone | isolated execution only (T2), reviewed + signed | review capacity (packs/week), delisting drill, 90 days of S2 with no code-execution incident |

**Never a stage:** session/cookie access, admin scopes, the payment/checkout-equivalent page.

And "safe" needs a definition, or the ladder is vibes:

1. a threat model **per capability** (what can this scope do if abused?);
2. a red-team pack per stage (malicious, buggy, slow, spammy);
3. eval checks promoted to **publish gates** (the vocabulary check already exists — `packages/eval/src/checks/manifest.ts`);
4. a canary tenant and a tested rollback;
5. attribution: per-pack error rate, latency and API usage in telemetry, so an incident names the culprit.

---

## What this means for the SDK plan

| Your idea | Keep it? | Shape it as |
|---|---|---|
| Separate API for packs | ✅ | A **pack gateway** with capability tokens, scopes, projections and per-pack logging |
| Shared code can't touch internals | ✅ | Bundle + catalog separation (storefront vs admin) — **and** the gateway, since code separation alone is not a boundary |
| Internal code encrypted/compressed | ⚠️ | Obfuscation for IP only; remove it from the security argument |
| Expose gradually as we learn it is safe | ✅ | The S0→S3 ladder, gated by the five evidence items above |

The good news: **A and C are mostly policy and plumbing on top of what exists** — you already have capabilities,
permissions, projection-shaped DTOs, release pinning, signing and an eval harness. The missing piece is the pack
credential and the gateway that refuses to fall back to the user's session.

---

## Sources

**In-repo:** `packages/client/src/main.tsx:5` (admin statically imported into the storefront entry) ·
`packages/client/src/platform/catalog.ts:4,13` (admin schemas merged into the single catalog) ·
`packages/server/src/domains/capabilities/routes.ts:26-134` (permission-gated, idempotent dispatch) ·
`packages/server/src/domains/tenant/routes/components.ts:11-24` (pack publish) ·
`packages/eval/src/checks/manifest.ts` (vocabulary check available as a gate) ·
`docs/2026-11-25/eval/09-pack-trust-model.md`, `11-shopify-apps-deconstructed.md`.

**External:** [Shopify — protected customer data (redaction)](https://shopify.dev/docs/apps/launch/protected-customer-data) ·
[Webflow — code components](https://developers.webflow.com/code-components/introduction).
