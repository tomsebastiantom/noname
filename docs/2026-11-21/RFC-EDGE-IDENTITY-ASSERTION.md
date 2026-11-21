# RFC — Edge Identity Assertion

**Status:** proposed — no code written
**Date:** 2026-11-21
**Supersedes:** the "token forwarding for `/api/edge/schema/:site`" decision in
[PERMISSION-PROJECTION-RFC](../2026-11-16/PERMISSION-PROJECTION-RFC.md)
**Depends on:** the three contract lanes named in `packages/workers/src/routes/proxy.ts`

---

## 1. Decision

Stop forwarding the caller's bearer token to the origin. The edge mints a **short-lived signed assertion** describing
the authenticated caller, and the origin verifies it with the shared secret it already holds.

This is not a novel design. Every major identity-aware proxy does it, and one of them documents the unsigned-header
alternative as legacy precisely because it cannot be verified.

---

## 2. The problem

Today the edge forwards the raw JWT whenever a route is not the checkout lane. The origin re-verifies it and derives
permissions from the token's project-role claims. That gives genuine defence in depth — the origin trusts no claim it
did not verify — but it means the long-lived IdP token crosses an extra hop for every projected request.

Why the origin needs it at all: `resolveSchemaPermissions` projects admin components by the session's permission set,
and that set comes from claims (`resolveAuthContextFromVerifiedPayload`). The edge's HMAC identity carries
`org / user / role` — one role, not the claim set — so it cannot answer the projection question alone.

The choice is therefore not "forward or don't". It is **what the origin is allowed to trust**.

---

## 3. Prior art

| System | Mechanism | Verification | Source |
|---|---|---|---|
| **Google IAP** | `x-goog-iap-jwt-assertion` — ES256 JWT, ≤10 min lifetime, claims `sub`/`email`/`aud`/`iss` | Origin fetches IAP public keys (`kid`) and verifies. Google states that if IAP is bypassed, the *unsigned* identity headers `x-goog-authenticated-user-*` can be forged — the signed JWT is the secure alternative; IAP also strips client-supplied `x-goog-*` headers. | [docs.cloud.google.com](https://cloud.google.com/iap/docs/signed-headers-howto) |
| **Cloudflare Access** | `Cf-Access-Jwt-Assertion` — RS256 JWT | Origin verifies against the team's JWKS; must also check `aud` (per-application AUD tag) and `iss`. Keys rotate every 6 weeks, previous key valid 7 days. | [developers.cloudflare.com](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) |
| **AWS ALB OIDC** | `x-amzn-oidc-data` — ES256 JWT of user claims | *"To ensure security, you must verify the signature of `x-amzn-oidc-data` and confirm that the `signer` field … matches your ALB's ARN."* Public key by `kid` per region. | [docs.aws.amazon.com](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/listener-authenticate-users.html) |
| **AWS ALB (legacy)** | `x-amzn-oidc-accesstoken`, `x-amzn-oidc-identity` — plaintext | *"This header is unsigned and cannot be independently verified by your application."* Documented as legacy, kept for backward compatibility only. | same |
| **oauth2-proxy** | `X-Forwarded-User/Email/Groups`, `X-Auth-Request-*` — **unsigned**; optional `--pass-authorization-header` forwards the OIDC ID token | Trusts the network. Its own docs warn that with `--reverse-proxy` you must configure trusted proxy IPs or *"a client that can reach OAuth2 Proxy directly may be able to spoof forwarded headers."* | [oauth2-proxy.github.io](https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview) |

### What they agree on

1. **The proxy, not the client, is the identity source.** The assertion is minted after authentication, and inbound
   copies of the header are stripped (IAP does this explicitly).
2. **Short lifetime.** IAP caps its assertion at 10 minutes; the assertion is per-request in every design.
3. **Signature + audience + issuer are all checked.** A valid signature alone is not enough — Cloudflare's docs say
   so directly: *"A valid signature alone does not establish that the token is valid for your application."*
4. **Unsigned identity headers are a known anti-pattern.** AWS labels them legacy; oauth2-proxy warns about
   spoofing.

Our current HMAC (`x-org-id` + `x-user-id` + `x-role` + HMAC) is the same shape as the oauth2-proxy pattern: signed,
but not an assertion with claims, audience or lifetime. It is not spoofable (the HMAC covers the values), but it
cannot carry a permission set, which is exactly why we ended up forwarding the token.

---

## 4. Proposed design

### 4.1 Header

`x-noname-assertion: <base64url(payload)>.<base64url(hmac)>`

- The edge **deletes any inbound copy** of this header before minting. Without that step a client could pass its own
  assertion; with it, the origin can trust the header's presence to mean "the edge authenticated this request".
- Keep the existing `x-org-id` / `x-user-id` / `x-auth-hmac` headers during the transition; the assertion is additive.

### 4.2 Payload

```jsonc
{
  "v": 1,
  "iss": "https://edge.noname.dev",   // configurable; must match the origin's expectation
  "aud": "https://api.noname.dev",    // the origin this assertion is for
  "org": "org-123",
  "sub": "user-456",                   // verified JWT subject; absent for anonymous
  "roles": ["owner", "editor"],        // exactly the roles from the verified token's project claims
  "sid": "session-uuid",               // when known
  "iat": 1763712000,                   // seconds
  "exp": 1763712060,                   // 60s — assertion is per-request, not a session
  "jti": "req-uuid"                    // correlates with request id logs, cannot be replayed across requests
}
```

Rules:

- `roles` comes **only** from the signature-verified token; never from a request header or body.
- Anonymous requests carry `sub: null, roles: []` — the projection then sees no permissions and core components stay
  public (the existing anonymous-sees-public rule).
- 60 seconds, because the origin verifies and acts within one request. There is no offline use.

### 4.3 Verification at the origin

In `orgMiddleware` (before any handler):

1. If `x-noname-assertion` is absent → behave as today (fall back to the HMAC headers). This is what makes rollout
   safe and lets a rolling deploy mix old and new workers.
2. Recompute the HMAC over the payload with `WORKER_SERVER_SECRET`. Mismatch → `401`.
3. Check `exp > now` with 30s skew, `aud` equals the configured API origin, `iss` equals the configured edge issuer.
4. Expose `{ org, sub, roles, sid }` on the context as the *asserted* identity.

The HMAC covers the payload; the payload carries its own audience and lifetime. That is structurally the same as
AWS's `x-amzn-oidc-data` minus the asymmetric key.

### 4.4 Projection uses the assertion

`resolveSchemaPermissions` becomes:

```
roles = asserted.roles                     // verified, signed, from the edge
permissions = permissionsForServiceRoles(roles)
if (platformOrg) permissions ∪= zitadelRoleLookup(asserted.sub)   // unchanged, subject only
```

No token, no `verifiedTokenPayload` call on this path. The ZITADEL platform path already works from the subject
alone, so it does not need the token either.

### 4.5 Which lanes forward what

| Lane | Token today | Token after | Asserted roles |
|---|---|---|---|
| `required` (documents, commerce ops, admin) | forwarded | **unchanged** — the origin calls upstream APIs with the user's own token and verifies it | available |
| `optional-forwarded` (schema) | forwarded | **stops** | used for projection |
| `optional-hmac` (checkout) | stripped | stripped | available |

Only the schema lane changes. That is deliberate: routes that hand the token to an upstream (or mint agent tokens)
keep re-verifying it, so defence in depth is preserved exactly where it carries risk.

---

## 5. What this buys, and what it does not

| Property | Before | After |
|---|---|---|
| Origin trusts no unsigned claim | ✅ | ✅ (assertion is signed) |
| Long-lived IdP token crosses an internal hop | yes, for schema | **no** |
| Origin can resolve permissions without the token | no | **yes** |
| Origin can prove the *edge* minted the identity | ✅ HMAC | ✅ HMAC + `iss`/`aud`/`exp` |
| A compromised edge can mint permissions | n/a | **yes** — same trust it already has; bounded to 60s and audited at both ends |
| Replay of a captured assertion | n/a | bounded to 60s; `jti` + `sid` let an operator correlate and detect reuse |

The honest loss: the origin no longer independently derives roles from the IdP token on the projection path; it trusts
the edge's extraction. That is the same trust the edge already has for authentication, now made explicit and bounded
in time — which is why the RFC exists rather than a quiet change.

---

## 6. Rollout

1. **Edge mints** the assertion on every request it authenticates (additive; nothing reads it yet).
2. **Origin verifies when present**, falls back to the HMAC headers otherwise. Deploy in either order.
3. **Projection switches** to asserted roles; compare against the token-derived set in logs for a week
   (`projection_role_mismatch` counter — must stay 0).
4. **Schema lane stops forwarding** the token; the contract test flips from `optional-forwarded` to `optional-hmac`
   with a comment pointing here.
5. Remove the fallback after one full deploy cycle.

Backout at any step: the assertion is additive, so reverting step 4 restores today's behaviour without a data change.

---

## 7. Tests

- Assertion sign/verify round-trip; tampered payload, wrong secret, expired `exp`, wrong `aud`, wrong `iss` all fail.
- An inbound client-supplied `x-noname-assertion` is stripped and replaced (spoofing test — the IAP lesson).
- Anonymous request carries `roles: []` and sees only public components.
- Projection parity: a matrix of role sets must produce the same component set from asserted roles as from token
  claims. This is the test that makes the migration safe.
- `jti` uniqueness per request; the same `jti` twice is accepted only within `exp` (no server-side replay store in
  v1 — documented, since the window is 60s and the assertion is not a bearer credential for anything else).

---

## 8. Rejected alternatives

- **Option B — edge computes permissions and asserts them.** Larger signed payload, faster to exceed header limits,
  and it moves the capability table's interpretation into the worker, where every capability change becomes a worker
  deploy. Asserting *roles* keeps one interpretation point (the origin).
- **Keep forwarding (status quo).** Defensible today, but it means the defence-in-depth argument is permanently tied
  to moving the user's credential around, and it is the only reason the schema lane is a special case.
- **Asymmetric keys instead of HMAC.** Ed25519 would let the origin verify without holding a minting secret — strictly
  better if the origin is ever operated by someone else. Worth it when the API is sold as a separate deployable;
  not needed for one deployment, and it adds key distribution to a system that already has Vault.

---

## 9. Open questions

1. **Secret rotation.** `WORKER_SERVER_SECRET` is currently one shared string with no rotation story
   ([SHARED-SECRET-STRATEGY](../2026-08-23/SHARED-SECRET-STRATEGY.md)). The assertion makes rotation more urgent:
   accept `kid` in the payload so two secrets can be valid during a roll.
2. **Clock skew.** 30s skew is copied from IAP; our edge and origin are separate hosts, so measure before shipping.
3. **Platform tokens with no roles in the token.** They already fall back to a ZITADEL lookup by `sub`; confirm the
   lookup is not per-request expensive enough to need a cache once every schema GET pays for it.

---

## 10. Sources

- Google IAP signed headers — <https://cloud.google.com/iap/docs/signed-headers-howto>
- Cloudflare Access JWT validation — <https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/>
- AWS ALB user authentication, including "legacy unsigned headers" — <https://docs.aws.amazon.com/elasticloadbalancing/latest/application/listener-authenticate-users.html>
- oauth2-proxy header options and trusted-proxy warning — <https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview>
- Current contracts: `packages/workers/src/routes/proxy.ts`
- Projection: [PERMISSION-PROJECTION-RFC](../2026-11-16/PERMISSION-PROJECTION-RFC.md)
