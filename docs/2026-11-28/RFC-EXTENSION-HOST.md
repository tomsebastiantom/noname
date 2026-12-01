# RFC — Extension host for tenant-authored UI (`EXT-01`)

**Status: options open.** What is decided (2026-12-01) is only the current state: **tenant bundles are disabled (option c)**. This document
records the options and **proposes (b)**; the owner has *not* chosen (b), and choosing it — or (a), or staying on (c) indefinitely — is an
open question. Nothing below is a commitment to build the host.

## Decision status (explicit, so nobody reads this as approved scope)

| option | status |
|---|---|
| **(c) keep tenant bundles disabled** | **in force today.** Zero risk; the capability is withdrawn. |
| **(b) sandboxed iframe + `postMessage` + CSP** | **proposed here, not decided.** The design below is what it *would* take; it is not agreed. |
| **(a) subdomain per tenant** | **not decided, and not recommended as the primary fix** (see below). |
| **Never re-enable** | a legitimate option: if no tenant ever authors a pack, (c) is the correct permanent state. |

Re-opening requires a decision, not this document. What would inform it: a tenant asking for authored UI, an estimate of (b)'s cost against
that demand, and whether `EXT-02`'s private/signed delivery has landed (it is a prerequisite for any re-enable).

## Problem

A tenant-built pack is loaded today with Module Federation:

```ts
// client/src/catalog-loader.ts
registerRemotes([{ name, entry: url, shareScope }]);
const mod = await loadRemote(`${name}/catalog`);
```

That executes the pack's JavaScript **in the platform origin**, in the same context as the admin app. A pack can therefore read
`document`, `localStorage`, form values, and call APIs with the signed-in user's session cookie — including on other tenants that user can
reach. Signature verification (EXT-02) proves the pack is the one the tenant published; it says nothing about whether the tenant's code may be
trusted with an admin's session. There is also no CSP.

Already fixed, and worth keeping: the only remote URL comes from `manifest.private`, derived server-side from the release pointer or the
tenant's own build — so a manifest write cannot point the client at an arbitrary URL.

## Options considered

| option | verdict |
|---|---|
| **(a) Subdomain per tenant** | Not chosen as the primary fix: it needs wildcard DNS/TLS and host→tenant routing, and it only isolates if the *whole app* moves off the API origin. Useful later for per-tenant branding; not a substitute for a code-execution boundary. |
| **(b) Sandboxed iframe + versioned `postMessage` + CSP** | **Target design.** One domain, real origin boundary, explicit protocol. |
| **(c) Disable tenant bundles until the host exists** | **Current state.** Zero risk today; the capability has no verified external user (only first-party demo/commerce packs). |

## Proposed design for (b) — not decided

```
┌──────────────────────────── host page (trusted origin) ─────────────────────────────┐
│  admin shell · platform components · session · APIs                                 │
│                                                                                     │
│   <iframe sandbox="allow-scripts" src="/pack-host/<tenant>/<name>/<version>">        │
│      └─ pack code runs here: no same-origin, no cookies, no parent DOM              │
│   </iframe>                                                                         │
│                                                                                     │
│   postMessage protocol v1 (typed, versioned, origin-checked both ways)              │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

**Isolation rules**

- `sandbox="allow-scripts"` and **never** `allow-same-origin` — that combination is what makes the iframe a separate origin;
- no session cookies reachable from inside (cookies are host-only), no `localStorage` overlap, no `document` access;
- CSP on the host page (`frame-src` restricted to the pack host path) and a CSP served *with* the pack document;
- the pack receives only what the protocol sends it — rendered props, theme tokens, and a capability token for actions it is allowed to
  request, never the session.

**Protocol v1** (versioned so an old pack keeps working when the host moves on)

| direction | message | notes |
|---|---|---|
| host → pack | `init { protocolVersion, tenant, theme, locale }` | first message; the pack must tolerate unknown extra fields |
| host → pack | `render { component, props }` | props are flat JSON — the same rule as the spec catalogue |
| host → pack | `dispose` | unmount, cancel in-flight work |
| pack → host | `ready { protocolVersion }` | host refuses to render a pack that never says ready |
| pack → host | `action { name, payload }` | executed **by the host** after its own authorisation check; the pack never gets a token with API access |
| pack → host | `resize { height }`, `error { message }` | layout and diagnostics |
| both | `ping`/`pong` | health, with a timeout that fails the frame closed |

Rules: exact `origin` match on every message, `event.source === iframe.contentWindow`, schema validation on receipt (zod, in
`@noname/contracts`), a hard size cap, and a startup timeout that replaces the frame with an error state rather than leaving a blank card.

**Fonts, styling, assets**: theme tokens cross as data (already the case for spec-driven UI); a pack may load its own styles *inside* its
frame only. Images/fonts come from the pack's own signed URL, never from the admin origin.

## Migration path (each step its own round)

1. **Packs remain disabled** (today's decision) — `ENABLE_TENANT_BUNDLES` default off; the manifest omits `private` unless explicitly enabled,
   and tests assert the client never registers a remote in the default configuration.
2. **Host module + protocol v1** in contracts, with a first-party "hello pack" fixture: proves init/render/action/dispose and the origin checks.
3. **One real first-party pack through the host** (the commerce pack is the natural first) — it becomes a normal pack, not a special case.
4. **Delete the Module Federation path** for tenant packs in the same change that enables the host (no shim, no dual path).
5. **Enable the flag** only after: CSP verified in a browser, a malicious-fixture test (a pack that tries `document.cookie`, `window.parent`,
   `fetch('/api')` and fails), and the signed-URL delivery from `EXT-02` in place.

## Acceptance criteria

- a tenant pack cannot read the session, the parent DOM, or platform storage — proven by an adversarial fixture, not by review;
- the host page's CSP blocks a pack document from loading anything outside its own origin;
- protocol versioning: a v1 pack still renders under a v1.1 host;
- no tenant pack executes in the platform origin in any configuration; the old loader is gone;
- first-party extensions that do not need isolation keep working without the iframe (they are ours; the boundary is for tenant code).

## Rejected

- **Trusting signature verification as isolation**: it authenticates the author, not the code's behaviour.
- **CSP alone on the same origin**: CSP cannot separate code that already shares an origin; it is a defence-in-depth layer here, not the
  boundary.
- **`allow-same-origin` "for convenience"**: it collapses the sandbox entirely.
- **Subdomain-only isolation without moving the app**: leaves the pack on the same origin as the session.

## Current state (the only decision so far, 2026-12-01)

Tenant bundles are **disabled** (`EXT-01 = c`). Nothing further is decided: whether to build (b), prefer (a), or keep packs disabled for good
remains the owner's call, and this document is the evaluation material for that call rather than an approved plan. Until a decision is taken,
`manifest.private` is not emitted, the client's remote loader is unreachable in production, and the finding stays PARTIAL.
