# RFC — Edge Identity Assertion

**Status:** **stage 2 implemented 2026-11-21** (Ed25519 + JWKS; the schema lane no longer forwards a bearer token).
Stage 1 (HMAC) was never needed as a separate release — the envelope shipped with `v`/`kid`/`aud`/`iss` from the start.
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

### 7.1 What shipped (2026-11-21)

| Piece | Where | Tests |
|---|---|---|
| Envelope primitives: sign, verify (signature → version → issuer → audience → lifetime), PKCS#8/SPKI import, public JWK | `packages/auth/src/edge-assertion.ts` | 13 |
| Edge minting, 60s lifetime, per-request `jti`, JWKS document, key cache | `packages/workers/src/assertion.ts`, `wrangler.toml` docs | 6 |
| `GET /.well-known/jwks.json` | `packages/workers/src/index.ts` | 2 |
| Origin verification against the fetched JWKS (TTL cache, `kid`-miss refetch, staleness bound), org-mismatch rejection, no downgrade to HMAC when an assertion is present | `packages/server/src/domains/auth/edge-assertion.ts`, `shared/org.ts` | 14 + 4 |
| Projection from asserted roles (with the token path kept for rolling deploys) | `packages/server/src/domains/edge/schema-permissions.ts` | via §7 parity |
| Inbound assertion stripped; two identity lanes collapsed into one rule | `packages/workers/src/routes/proxy.ts`, `proxy-identity.test.ts` | 7 |

**Deviations from the proposal above, and why:**

1. **No separate HMAC stage.** The envelope shipped with `v`, `kid`, `aud` and `iss` on the first pass, so the
   Ed25519 swap needed no payload change. Shipping a deliberate intermediate would have been churn.
2. **The origin fetches the JWKS; nothing is configured as a key.** The first pass read a `kid → spki` map from
   env. That was replaced before shipping, because a second source of truth is a security problem: a stale env
   entry keeps accepting a key that was meant to be revoked, and drift between config and reality is silent. The
   origin now treats `/.well-known/jwks.json` as the only authority, with the three guards from §10:

   - **staleness bound** (`EDGE_ASSERTION_JWKS_MAX_STALE_MS`, default 1h) — an old set fails closed rather than
     extending trust indefinitely;
   - **`kid`-miss refetch**, rate limited (`MIN_FETCH_INTERVAL_MS`, default 5s) so random kids cannot become a
     fetch flood, and single-flighted so concurrent misses share one request;
   - **boot warm-up** (`warmEdgeAssertionKeys` in `bootstrap.ts`) so the first request does not pay for the fetch.

   One consequence worth stating: **a well-formed but empty key set is authoritative**, not a fetch failure. It
   means "no key is valid right now" — a revoked deployment, or every key rotated out. Treating it as an error
   would keep the previous set alive and reverse the revocation, which is precisely the hole this exists to close.
   A malformed body, a non-2xx response, a redirect, or an oversized document are still failures.

   The fetch is deliberately narrow: `redirect: "error"` (a redirect would move us off the pinned host), 5s
   timeout, 100 KB cap, `https` required except on loopback, and only `OKP`/`Ed25519` entries imported.
3. **The token path remains as a fallback when no assertion is present.** A rolling deploy mixes old and new
   workers; a missing assertion means "old edge", not "attack". A *present but invalid* assertion is always `401`,
   which is the case that matters.

**Operating it:** `pnpm tsx scripts/edge-assertion-keys.ts --wrangler --name noname-edge` generates the pair and
stores the private key without it ever reaching stdout (§7.2). Rotation is additive: publish the new `kid`
alongside the old one, deploy, then remove the old entry.

**Key distribution:** the server needs only `EDGE_ASSERTION_JWKS_URL`, `EDGE_ASSERTION_ISSUER` and
`EDGE_ASSERTION_AUDIENCE`. Publishing a key is a worker deploy, and every consumer picks it up on the next refresh
or `kid` miss — no API redeploy, and no place for a stale copy to survive.

### 7.2 Why a key-generation script exists

Generating an Ed25519 pair looks trivial, which is exactly why it gets done from memory each time — and why the
mistakes are only discovered at runtime. The script (`scripts/edge-assertion-keys.ts`) encodes three traps:

1. **Format.** Workers import PKCS#8 and SPKI, and explicitly *do not support raw private-key import*. The common
   `openssl` recipes emit PEM, or a raw 32-byte seed, and fail at runtime — on the first authenticated request in
   production, not at generation time. The script emits what the runtime accepts, by construction.
2. **Routing.** One key pair, three destinations with different sensitivity: private → worker secret, public →
   worker var (served on the JWKS), `kid` → configuration. Swapping two of them is silent until every request 401s.
3. **`kid` convention.** The verifier and the JWKS both key off the id; hand-written ids drift (`edge-key`,
   `prod-2`), and then a rotation script assumes a shape that no longer holds.

A script also makes rotation a **procedure** rather than folklore: run the same command again, publish the new
`kid`, let the origin refetch. A doc describing the steps rots; a command that runs does not.

**What it deliberately is not:** a secret store (writes nothing, contacts nothing), part of CI (a key in a build log
is a leak), or the attestation key generator — attestation keys are a different family, per-org, held in Vault, with
a cryptoperiod measured in years rather than one measured in weeks. One script for both would be the key-separation
mistake.

**Hazard and mitigation.** Printing a private key exposes it to terminal scrollback, screen shares and shell
history. `--wrangler` pipes it straight into `wrangler secret put` on stdin — never argv (visible in process lists),
never a temp file, never stdout. `--dry-run` shows the command without running it. Without the flag the key is
printed, with an explicit warning, because a manual path still has to exist.

## 8. Rejected alternatives

- **Option B — edge computes permissions and asserts them.** Larger signed payload, faster to exceed header limits,
  and it moves the capability table's interpretation into the worker, where every capability change becomes a worker
  deploy. Asserting *roles* keeps one interpretation point (the origin).
- **Keep forwarding (status quo).** Defensible today, but it means the defence-in-depth argument is permanently tied
  to moving the user's credential around, and it is the only reason the schema lane is a special case.
- **Asymmetric keys instead of HMAC.** Ed25519 lets the origin verify without holding a minting secret — strictly
  better if the origin is ever operated by someone else. This is now implemented (stage 2): the edge holds the only
  private key, and the origin verifies through `@noname/signing`. Key separation between this family and release
  attestations is recorded in [KEY-MANAGEMENT](KEY-MANAGEMENT.md).

---

## 9. Open questions

1. **Secret rotation.** `WORKER_SERVER_SECRET` is currently one shared string with no rotation story
   ([SHARED-SECRET-STRATEGY](../2026-08-23/SHARED-SECRET-STRATEGY.md)). The assertion makes rotation more urgent:
   accept `kid` in the payload so two secrets can be valid during a roll.
2. **Clock skew.** 30s skew is copied from IAP; our edge and origin are separate hosts, so measure before shipping.
3. **Platform tokens with no roles in the token.** They already fall back to a ZITADEL lookup by `sub`; confirm the
   lookup is not per-request expensive enough to need a cache once every schema GET pays for it.

---

## 10. Long-term target — what "built right from the ground" means here

The permanent decision is the **envelope**, not the algorithm. Claims, audience, expiry, key id, and
"origin decides permissions" are the parts that are expensive to change later; the signature primitive is a
one-line swap if the envelope carries a `kid`. So build the envelope once and let the primitive improve.

### 10.1 The three stages

| Stage | Signing | Who can verify | Shared secret? | When |
|---|---|---|---|---|
| **1 — now** | HMAC-SHA256 (existing `WORKER_SERVER_SECRET`) | only the origin | yes | with this RFC |
| **2 — next** | Ed25519, `kid` in the header, JWKS published by the edge | any service, using a public key | **no** | after stage 1 proves parity |
| **3 — end state** | workload identity (mTLS / SPIFFE SVID) where the transport supports it; assertion only on hops that cannot | the peer, cryptographically | no | when the origin runs somewhere with a control plane (k8s + SPIRE) |

**Stage 2 is the sane end state for today's topology.** It removes the shared secret entirely — which also
retires the problem in [SHARED-SECRET-STRATEGY](../2026-08-23/SHARED-SECRET-STRATEGY.md) — and it means a
compromised origin can no longer *mint* identities, only consume them. That is a real security boundary, not a
theoretical one: with HMAC, every verifier is also a forger.

**Stage 3 is where this belongs eventually.** The textbook answer for hop-to-hop trust is not a bearer assertion
at all — it is mutual TLS with a short-lived workload certificate (SPIFFE/SPIRE), which is automatic rotation, no
secret distribution, and per-workload identity rather than per-deployment. We do not adopt it yet because
Cloudflare Workers bind client certificates at deploy time (not per request), and SPIRE needs a control plane we
do not operate. Adopting it prematurely would be a worse engineering decision than an Ed25519 assertion verified
against a cached JWKS.

### 10.2 Non-negotiables (true at every stage)

1. **Stateless verification on the hot path.** Cached public keys, no network call per request, no database read.
   This is what makes it scale — the check is a signature verification, not a lookup.
2. **Fail closed, and remove the fallback.** A missing or invalid assertion is `401`. The transition fallback in
   §6 has an end date, or it is a downgrade path.
3. **Audience and expiry are part of identity**, not optional metadata.
4. **One policy decision point.** The assertion carries facts (`org`, `sub`, `roles`); the origin maps facts to
   permissions. Never ship permissions in an assertion — it makes every capability change a worker deploy and
   moves the policy table into the blast radius.
5. **Least content.** Only what the origin needs. Not the raw token, not the full claim blob. A smaller assertion
   is a smaller leak.
6. **Defence in depth by layer:** network path (private link / mTLS) → signed assertion → server-side permission
   check. No single layer is trusted alone.
7. **Audit the decision, not just the failure.** The tamper-evident chain from
   [INTEGRITY-RECORD-DESIGN](../2026-11-20/INTEGRITY-RECORD-DESIGN.md) can record assertion rejections (wrong
   `aud`, expired, unknown `kid`) as chained events — so "who tried to become whom" is evidence, not a log line
   that scrolls away.

### 10.3 What we would regret skipping

- **`kid` in stage 1.** Without it, rotation means a flag day. With it, two secrets can be valid during a roll,
  which is the same overlap Cloudflare Access uses (6-week rotation, 7-day overlap).
- **`aud`/`iss` in stage 1.** Retrofitting them means an outage window where old and new edges disagree.
- **A version field (`v`).** The payload will change; a version makes "unknown format" a clean rejection rather
  than a parse error.
- **Per-environment keys.** A staging edge must never mint something production accepts. That is an `iss`/key
  separation, not a config convention.

### 10.4 Replay, honestly

At 60 seconds with no replay store, a captured assertion is usable for at most a minute, and only against the
audience it names. Mitigations exist in increasing cost: `jti` uniqueness checks in Redis (a lookup on the hot
path, which contradicts §10.2.1), request binding (hash of method + path + body inside the assertion — strong, and
it breaks caching), or mTLS channel binding (stage 3). For a single internal hop, expiry plus audience is the
right cost/benefit; a replay store belongs only if a future requirement says otherwise.

## 11. Sources

- Google IAP signed headers — <https://cloud.google.com/iap/docs/signed-headers-howto>
- Cloudflare Access JWT validation — <https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/>
- AWS ALB user authentication, including "legacy unsigned headers" — <https://docs.aws.amazon.com/elasticloadbalancing/latest/application/listener-authenticate-users.html>
- oauth2-proxy header options and trusted-proxy warning — <https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview>
- Current contracts: `packages/workers/src/routes/proxy.ts`
- Projection: [PERMISSION-PROJECTION-RFC](../2026-11-16/PERMISSION-PROJECTION-RFC.md)
