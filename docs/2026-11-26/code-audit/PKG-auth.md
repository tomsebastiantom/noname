> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/auth` — audit

> **Scope:** 29 files, 1,967 non-blank lines (17 source / 1,273; 12 test / 694) under `packages/auth/src`.
> **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

`@noname/auth` is a **policy library plus verification primitives**, not an auth runtime. It declares the
permission vocabulary and the role→permission algebra, and verifies credentials (JWT access tokens, the edge
Ed25519 assertion). It owns no routes, no server-side session store, no user table, no ZITADEL SDK wiring
([`README.md:3-5`](../../../packages/auth/README.md:3), [`README.md:19-27`](../../../packages/auth/README.md:19)).

**Isomorphic?** In the runtime-neutral sense, yes: the four foundation packages contain **0** `node:` imports
(`git grep -n 'node:' -- packages/auth/src packages/signing/src packages/shared/src packages/contracts/src` → no
hit outside one comment at [`base64.ts:4`](../../../packages/signing/src/base64.ts:4)), no React, no zod;
`@noname/signing` is the only dependency ([`package.json:20-22`](../../../packages/auth/package.json:20)). Every
API used is a Web/Node-18+ global. It is **not pure**: network I/O and crypto, so sharing works but couples the
client bundle to the whole barrel (`AUTH-05`).

**Consumers:** 113 TypeScript files import it — 94 server, 8 workers, 5 client, 2 verticals, 2 eval, 1 catalog,
1 seeding; 23 are tests, so **90 non-test files**
(`git grep -l @noname/auth -- packages apps` → 125 paths incl. `package.json`/README; filtered to `*.ts(x)`).

**Public surface** ([`index.ts:1-103`](../../../packages/auth/src/index.ts:1)), grouped:

| Concept | Exports |
|---|---|
| Vocabulary | `PERMISSIONS` (30 keys), `PermissionKey`, `isPermissionKey`, `PLATFORM_ROLES` (9), `STAFF_ROLES`, `isPlatformRole`, `isStaffRole`, `ROLE_PERMISSIONS`, `SERVICE_ROLE_PERMISSIONS`, `PLATFORM_ONLY_PERMISSIONS` |
| Algebra | `expandPermissions`, `expandPermissionsFromKeys`, `hasPermission`, `permissionsForServiceRoles`, `primaryTeamRole`, `primaryRoleFromKeys`, `canDraft`, `canDraftFromPermissions`, `intersectAgentPermissions`, `actorHasPermission` |
| Capability projection | `COMPONENT_PERMISSIONS`, `ADMIN_ROUTE_PERMISSIONS`, `ACTION_PERMISSIONS`, `PermissionRule`, `matchesPermissionRule`, `STAFF_PERMISSION_ANY` |
| Actors + assignment | `AuthActor` = `HumanActor`\|`AgentActor`\|`MachineActor`, `AGENT_ALLOWED_PERMISSIONS`, `WriteAudit`, `withWriteAudit`, `writeAuditFromActor`, `ACCESS_MANAGER_ASSIGNABLE_ROLES`, `canAssignRole`, `isAccessManagerAssignableRole`, team-slot predicates |
| Decode / verify | `decodeAccessTokenPayload`, `userIdFromAccessToken`, `orgIdFromTokenPayload`, `rolesFromTokenPayload`, `zitadelProjectRolesClaimKey`, `allowProjectIdFallbackFromEnv`, `verifyAccessToken`, `verifyEdgeAssertion`, `signEdgeAssertion`, `EDGE_ASSERTION_*` |
| Context resolution | `resolveAuthContextFromVerifiedPayload`, `resolveAuthContextFromAccessToken`, `resolveIdentityFromTokenPayload`, `rolesFromJwt`, `permissionsFromJwt`, `staffUiRoleFromJwt`, `fetchUserinfo`, `accessTokenFromRequest`, `fetchWithTimeout`, `isEditModeUrl` |

**Must never do:** decide *who holds a role* (ZITADEL does), write sessions, or grow a route table — all hold
today; it has grown one thing it should not, a generic HTTP primitive (`AUTH-05`). **Authority:** this package
decides what a ZITADEL role key *means* ([`permissions.ts:4-13`](../../../packages/auth/src/permissions.ts:4));
ZITADEL only decides *membership*. That split is prose only — see `AUTH-01`.

## 2. Findings

`LRC-A…H` are package-local root causes (candidates for `02-SYSTEMIC-ROOT-CAUSES.md`), stated once and reused.

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `AUTH-01` | S2 | AX | Duplicated source of truth (6 declarations) | role/permission lists in 2 code + 4 doc homes | LRC-A |
| `AUTH-02` | S1 | SEC | Fail-open default (subtractive grant) | [`permissions.ts:94-104`](../../../packages/auth/src/permissions.ts:94) | LRC-B |
| `AUTH-03` | S2 | OPS | Inconsistent error taxonomy / error swallowing | `verify.ts:145-154`, `userinfo.ts:45-50` | LRC-C |
| `AUTH-04` | S2 | SEC | Contract violation: throws instead of failing closed | [`edge-assertion.ts:134-139`](../../../packages/auth/src/edge-assertion.ts:134) | LRC-D |
| `AUTH-05` | S3 | AX | Loose layering: network runtime in the policy package | [`fetch-with-timeout.ts:1-19`](../../../packages/auth/src/fetch-with-timeout.ts:1) | LRC-E |
| `AUTH-06` | S3 | SM | Dead code / test-only seam | [`resolve-auth-context.ts:82-91`](../../../packages/auth/src/oidc/resolve-auth-context.ts:82) | LRC-F |
| `AUTH-07` | S3 | SEC | Ambiguous trust input (three transports, no policy) | [`request-token.ts:6-27`](../../../packages/auth/src/http/request-token.ts:6) | LRC-G |
| `AUTH-08` | S3 | DX | Primitive obsession: consumers cannot use the vocabulary type | [`action-contracts.ts:13-58`](../../../packages/catalog/src/action-contracts.ts:13) | LRC-H |

## 3. Findings in detail

### `AUTH-01` — The role and permission vocabulary is declared six times and nothing compares the copies
- **Symptom:** adding a role or permission is a multi-package edit; forgetting one copy yields a runtime 400 or a
  stale document that code calls "canonical". The **role list** lives in: (1) `PLATFORM_ROLES`
  ([`permissions.ts:70-80`](../../../packages/auth/src/permissions.ts:70)); (2) a hand-written zod enum
  `staffRoleSchema` validating invites and role updates
  ([`schemas.ts:90-99`](../../../packages/server/src/domains/auth/routes/schemas.ts:90)); (3)-(6) four documents
  enumerating ≥8 of the 9 names (`docs/2026-08-03/ACCESS-AND-ROLES.md`, `…/ROLES-AND-SCOPE-v2.md`,
  `docs/2026-11-07/EVAL-D4-ROLES-DESIGN.md`, `…/VERIFICATION-LOG.md`).
- **Evidence:** [`permissions.ts:13`](../../../packages/auth/src/permissions.ts:13) names `ACCESS-AND-ROLES.md` as
  canonical, but it holds **14 of the 30** permission keys and **8 of the 9** roles (missing `trace_viewer`);
  `ROLES-AND-SCOPE-v2.md` holds 12 of 30 (matching each `PERMISSIONS` value / `PLATFORM_ROLES` entry against
  every `docs/**/*.md`). `staffRoleSchema` has **no test reference** (`git grep -n staffRoleSchema -- packages` →
  `schemas.ts:90,105,112` only).
- **Root cause:** **LRC-A** — the vocabulary is exported as *data* but never as a closed type/validator other
  runtimes must consume, and nothing is generated, so each boundary (zod, docs) re-types it by hand.
- **Impact now:** a new role in `PLATFORM_ROLES` is rejected with 400 by the invite route until `schemas.ts` is
  edited; the doc teaches a 16-key permission model.
- **Impact at 10×:** every new capability needs 2 code + up to 4 doc edits; reviewers cite the doc, not the code.
- **Fix:** derive consumers from the one list — `staffRoleSchema = z.enum(STAFF_ROLES)`; replace doc tables with a
  generated block (`pnpm docs:permissions`, diff-checked in CI). Invariant: *a role name may be spelled only in
  `permissions.ts` and generated files.*
- **OSS precedent:** Casbin keeps one policy model every enforcer loads; Keycloak defines realm roles centrally and clients only reference them — "vocabulary is data with exactly one producer".
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** add a test that hard-codes the 8 strings — that is a seventh copy.

### `AUTH-02` — A tenant admin's bundle is "everything minus a hand-maintained blocklist", so a new permission is granted by default
- **Symptom:** `admin` receives every permission not in a five-element set. Any future cross-tenant permission is
  granted to every tenant admin the moment it is added, unless the author remembers the blocklist.
- **Evidence:** [`permissions.ts:88-104`](../../../packages/auth/src/permissions.ts:88) —
  `ALL_PERMISSIONS = Object.values(PERMISSIONS)`, then `TENANT_PERMISSIONS = ALL_PERMISSIONS.filter(p => !PLATFORM_ONLY_PERMISSIONS.has(p))`,
  then `admin: TENANT_PERMISSIONS` ([`permissions.ts:158-168`](../../../packages/auth/src/permissions.ts:158)).
  `PLATFORM_ONLY_PERMISSIONS` is a literal 5-key set
  ([`permissions.ts:94-100`](../../../packages/auth/src/permissions.ts:94)), so `admin` expands to **25 of 30**
  keys including `machines:define`, `agent:manage`, `integrations:manage`
  ([`permissions.ts:39-44`](../../../packages/auth/src/permissions.ts:39)). The only guard iterates the *current*
  blocklist, so it cannot see a new key
  ([`permissions.test.ts:102-111`](../../../packages/auth/src/permissions.test.ts:102)).
- **Root cause:** **LRC-B** — the grant rule is subtractive ("all, except a list") while the trust requirement is
  additive ("each privileged key is named"); the default direction of change is over-grant.
- **Impact now:** no exploit — today's five keys are excluded and tested, but three comments already defend
  against the default rather than state a grant ([`permissions.ts:52-65`](../../../packages/auth/src/permissions.ts:52)).
- **Impact at 10×:** a new `billing:platform` key is granted to every tenant admin by default and no test fails.
- **Fix:** make `ROLE_PERMISSIONS.admin` an explicit array, or classify every key `scope: "tenant" | "platform"`
  next to `PERMISSIONS` and assert each key is classified. Invariant: *a permission grants nothing until a role
  names it.*
- **OSS precedent:** AWS IAM is additive/default-deny — a new action is never attached to an existing principal until a policy names it; Kubernetes RBAC aggregates only listed rules.
- **Effort / risk:** S / low; **Depends on:** `AUTH-01`.
- **Do not:** add more keys to `PLATFORM_ONLY_PERMISSIONS` and call it fixed.

### `AUTH-03` — Every auth failure collapses to `null`, `[]` or `"customer"`, so an IdP outage looks like a permission denial
- **Symptom:** when the JWKS fetch, key import or OIDC userinfo call fails, callers see "no token" (401) or "no
  permissions" (403). Nothing in this package logs or classifies the cause.
- **Evidence:** **zero** logging calls (`git grep -n 'console\.\|logger\|pino' -- packages/auth/src` → no
  non-test hits) and **9 `catch` blocks**, of which `rolesFromUserinfo` returns `[]` on *any* error
  ([`userinfo.ts:45-50`](../../../packages/auth/src/oidc/userinfo.ts:45)) and `verifyAccessToken` maps a
  key-resolver exception to `null` ([`verify.ts:145-154`](../../../packages/auth/src/jwt/verify.ts:145)). Callers
  invent the meaning: the server treats a failed authorization lookup as "leave permissions empty; the route
  returns 403" ([`guards.ts:196-209`](../../../packages/server/src/domains/auth/guards.ts:196)); the edge sets
  `role = primaryRoleFromKeys([]) = "customer"`
  ([`permissions.ts:279-285`](../../../packages/auth/src/permissions.ts:279)). Of the 9 catches, 6 are pure
  parse/verify steps that fail closed (`decode.ts:8,26`, `verify.ts:58,95,180`, `edge-assertion.ts:126`), 2 decide
  authorization from a swallowed error (`userinfo.ts:48`, `verify.ts:151`), 1 lets malformed input proceed
  (`AUTH-07`).
- **Root cause:** **LRC-C** — failure is modelled as a single `null`, so "credential invalid" vs "keys
  unreachable" vs "IdP error" cannot cross the boundary and each caller re-invents a fallback.
- **Impact now:** a userinfo outage silently downgrades every user whose roles live only in userinfo to
  `customer`, with no log line; a JWKS outage 401s all traffic with a "sign in" message.
- **Impact at 10×:** incident triage starts at the client; each new caller (agent, machine, eval) copies the
  catch-and-empty pattern.
- **Fix:** return a discriminated result —
  `{ ok: true, payload } | { ok: false, reason: "invalid" | "keys_unavailable" | "idp_error" }` — map only
  `invalid` to 401/403, the others to 503 + a metric; `resolveRolesFromTokenPayload` propagates instead of
  returning `[]`. Invariant: *an availability failure can never be expressed as an empty permission set.*
- **OSS precedent:** RFC 6750 §3.1 separates `invalid_token` from `insufficient_scope`; Kubernetes `SubjectAccessReview` returns allow/deny with a reason, never an empty set.
- **Effort / risk:** M / med (4 call sites + tests); **Depends on:** `AUTH-04`.
- **Do not:** log inside the package — a library that logs cannot be silenced by its host.

### `AUTH-04` — `verifyEdgeAssertion` throws on a malformed signature instead of returning `{ ok: false }`
- **Symptom:** a header with well-formed header/payload and an un-decodable signature raises
  `InvalidCharacterError` out of a function documented as returning a result union; the server call is not inside
  a `try`, so the request becomes a 500 instead of a 401.
- **Evidence:** [`edge-assertion.ts:117-139`](../../../packages/auth/src/edge-assertion.ts:117) parses header and
  payload inside `try`, but decodes the signature **outside** it
  ([`edge-assertion.ts:137`](../../../packages/auth/src/edge-assertion.ts:137)); the decoder calls `atob`
  unguarded ([`base64.ts:21-31`](../../../packages/signing/src/base64.ts:21)). `atob("!!!")` throws
  `InvalidCharacterError` (verified: `node -e "atob('!!!')"`). The middleware awaits the wrapper with no `try`
  ([`org.ts:85-99`](../../../packages/server/src/platform/org.ts:85)). No test covers it: the only malformed case
  has **two** segments and fails at the length check
  ([`edge-assertion.test.ts:177-182`](../../../packages/auth/src/edge-assertion.test.ts:177)). `static-only`.
- **Root cause:** **LRC-D** — "fail closed" is implemented by early returns in the *checks*, not by making the
  function total; one decode outside the guard re-opens the exception path.
- **Impact now:** every request with a corrupted `x-noname-assertion` yields a 500 (alarm noise, stack traces);
  no bypass, because the throw precedes any use of the signature result.
- **Impact at 10×:** a retrying/scanner client can drive a 500 storm on every tenant's identity path.
- **Fix:** wrap the whole body in `try { … } catch { return { ok: false, reason: "bad_signature" } }` (or make
  `fromBase64` total) and add the missing case. Invariant: *no input reaches `atob`/`JSON.parse`/`importKey`
  without an error boundary.*
- **OSS precedent:** Go `jwt.Parse` and Rust `jsonwebtoken` return `error`/`Err` for malformed input; neither panics on attacker bytes.
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** add a `try` only at the server call site — the next consumer repeats the bug.

### `AUTH-05` — The permission package ships a generic HTTP primitive used by 7 files in 3 packages
- **Symptom:** importing a permission constant pulls in HTTP timeout policy (10 s default, 256 KiB body cap) and
  an OIDC fetch implementation. The package's contract is "policy"; its surface is partly transport.
- **Evidence:** [`fetch-with-timeout.ts:1-19`](../../../packages/auth/src/fetch-with-timeout.ts:1) is imported by
  **7 non-auth files** (`git grep -l fetchWithTimeout -- packages` minus `packages/auth/`): client
  `admin-panel-prefetch.ts`, `use-app-page-loader.ts`; server `adapters/zitadel/jwks.ts`; workers `jwks-cache.ts`,
  `resolve-slug.ts`, `routes/proxy.ts`, `routes/storefront.ts`. `fetchUserinfo` adds OIDC I/O with its own cap
  ([`userinfo.ts:10-38`](../../../packages/auth/src/oidc/userinfo.ts:10)). The README lists the helper as intended
  ([`README.md:17`](../../../packages/auth/README.md:17)) — a deliberate decision that has outgrown its reason.
- **Root cause:** **LRC-E** — no package owns "outbound HTTP policy"; `@noname/shared` forbids fetch wrappers
  ([`README.md:28`](../../../packages/shared/README.md:28)), so the nearest fleet-wide package absorbed it.
- **Impact now:** the client imports the whole auth barrel for a `setTimeout` wrapper
  ([`use-app-page-loader.ts:3`](../../../packages/client/src/platform/use-app-page-loader.ts:3)); timeouts are
  chosen per call site (20 s client, 10 s default, `JWKS_FETCH_TIMEOUT_MS` server) with no shared budget.
- **Impact at 10×:** each new outbound call has three plausible homes and copies the helper; timeout policy drifts.
- **Fix:** move `fetchWithTimeout` + body caps to a small `@noname/http`; keep only OIDC *policy* here. Invariant:
  *the auth package exports no symbol whose name is a transport concern.*
- **OSS precedent:** `golang.org/x/oauth2` takes an injected `*http.Client`; the protocol package never owns the transport, which lets hosts set timeouts, proxies and retries.
- **Effort / risk:** S / low (mechanical move + 7 imports); **Depends on:** nothing.
- **Do not:** move it to `@noname/shared` — that trades one boundary violation for another.

### `AUTH-06` — The unverified resolver the package warns against is still exported, with zero consumers
- **Symptom:** two functions differ only by trust level, both public, and the unsafe one is unused. Nothing stops
  the next author from picking it.
- **Evidence:** [`resolve-auth-context.ts:82-91`](../../../packages/auth/src/oidc/resolve-auth-context.ts:82)
  (`resolveAuthContextFromAccessToken`, "no signature verification") vs the safe twin at
  [`resolve-auth-context.ts:93-106`](../../../packages/auth/src/oidc/resolve-auth-context.ts:93). Consumers: safe
  twin → **4 production files** (`agent/index.ts:40`, `auth/guards.ts:183`, `auth/routes/session.ts:25`,
  `edge/schema-permissions.ts:65`); unsafe twin → **0**
  (`git grep -n resolveAuthContextFromAccessToken -- packages apps` → `README.md:43` only). Same for
  `decodeAccessTokenPayload`: 0 production callers.
- **Root cause:** **LRC-F** — exports accumulate because deletion is never part of the change; deprecation is
  prose ([`index.ts:63`](../../../packages/auth/src/index.ts:63)) rather than a removed symbol.
- **Impact now:** an attractive unsafe helper sits beside the safe one in the barrel; the ADR mandating
  verification ([`verified-token.ts:1-15`](../../../packages/server/src/domains/auth/verified-token.ts:1)) argues
  against shipped code.
- **Impact at 10×:** with 90 importing files, the chance one new caller picks the unverified path grows linearly;
  the failure is silent privilege escalation.
- **Fix:** delete `resolveAuthContextFromAccessToken`; make `decodeAccessTokenPayload` internal. Invariant: *no
  exported function produces permissions from an unverified token.*
- **OSS precedent:** Spring Security's public `JwtDecoder` only returns verified tokens; unverified parsing is not API, so it cannot be chosen by accident.
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** keep it "for tests" — tests use `rolesFromJwt` with a literal payload.

### `AUTH-07` — Token extraction accepts header, query and cookie identically, and proceeds on malformed input
- **Symptom:** any of three transports authenticates a request with no way to restrict which; a cookie value that
  fails percent-decoding is returned raw instead of rejected.
- **Evidence:** [`request-token.ts:6-27`](../../../packages/auth/src/http/request-token.ts:6) — Bearer header,
  then `?access_token=` (EventSource), then a cookie `access_token`; the cookie branch's `catch` returns the
  *undecoded* value ([`request-token.ts:19-24`](../../../packages/auth/src/http/request-token.ts:19)). The cookie
  is script-written, non-`HttpOnly`, `domain=.localhost`, `SameSite=Lax`
  ([`session.ts:5-11`](../../../packages/client/src/auth/session.ts:5)) yet has the same authority as a header on
  every worker request ([`workers/src/auth.ts:48`](../../../packages/workers/src/auth.ts:48),
  [`proxy.ts:244`](../../../packages/workers/src/routes/proxy.ts:244)).
- **Root cause:** **LRC-G** — a single "find a token anywhere" function is the only extraction policy, so
  transport choice is not a decision any caller can make.
- **Impact now:** the cookie transport is accepted on GET navigations by construction; safety depends on
  `SameSite` and on every GET being non-mutating — a property no test asserts here.
- **Impact at 10×:** a second client surface (embed, extension) reuses the cookie path and CSRF safety becomes an
  assumption about every future route.
- **Fix:** take accepted transports as an argument (`{ header: true, query: "eventstream" }`), reject on decode
  failure, anchor the cookie match. Invariant: *a transport is enabled explicitly, never inherited.*
- **OSS precedent:** RFC 6750 §2 defines three transports but requires the resource server to declare which it accepts; ASP.NET Core models them as distinct authentication schemes.
- **Effort / risk:** S / med (4 call sites); **Depends on:** nothing.
- **Do not:** delete the query transport — `useCommsInboxStream.ts:32` needs it.

### `AUTH-08` — Consumers cannot reference the vocabulary as a type, so their tables degrade to `string`
- **Symptom:** a table mapping actions to permissions types its permission as `string`, so a typo compiles and is
  never validated against `PERMISSIONS`.
- **Evidence:** [`action-contracts.ts:13-22`](../../../packages/catalog/src/action-contracts.ts:13) declares
  `permission: string; audience: readonly string[]`, with values such as `"commerce:orders_view"`
  ([`action-contracts.ts:30-58`](../../../packages/catalog/src/action-contracts.ts:30)). The import-time validator
  checks only audience roles via `isPlatformRole`
  ([`contracts.ts:16-33`](../../../packages/eval/src/contracts.ts:16)); `isPermissionKey` exists
  ([`permissions.ts:214-216`](../../../packages/auth/src/permissions.ts:214)) but is unused. Role names *are*
  checked — the intended pattern is applied to half the vocabulary.
- **Root cause:** **LRC-H** — `PermissionKey` is a derived union with no runtime companion a data table can be
  validated against, so consumers fall back to `string` and lose both checks.
- **Impact now:** a wrong key passes the build; `@noname/eval` reports it as a capability mismatch, not a
  vocabulary error.
- **Impact at 10×:** every new consumer table (agents, machines, reports) re-invents an untyped mapping.
- **Fix:** `permission: PermissionKey`, and `isPermissionKey(contract.permission)` in `validateActionContracts`.
  Invariant: *no data table names a permission as `string`.*
- **OSS precedent:** OpenFGA declares types/relations in one authorization model; a check can only reference a declared relation, so an undeclared name is a model error.
- **Effort / risk:** S / low; **Depends on:** `AUTH-01`.
- **Do not:** add only a `satisfies` assertion — runtime data still needs the check.

## 4. What is already right (protect it)

- **The algebra is pure.** `expandPermissions`, `hasPermission`, `canDraft*`, `primaryTeamRole`,
  `primaryRoleFromKeys` are total with no I/O; `expandPermissionsFromKeys` is pure too
  ([`permissions.ts:229-236`](../../../packages/auth/src/permissions.ts:229)) but has **no direct test** — only
  indirect coverage ([`permissions.test.ts:61-67`](../../../packages/auth/src/permissions.test.ts:61),
  `eval/checks/roles.test.ts:32`). Add a table test (unknown keys ignored, duplicates deduped, `customer` not
  staff) before touching `permissions.ts`.
- **There is no wildcard.** `hasPermission` is exact membership and `isPermissionKey` an exact allowlist
  ([`permissions.ts:238-246`](../../../packages/auth/src/permissions.ts:238)), so the only over-grant lever is a
  role bundle — exactly `AUTH-02`. Tenant admin cannot receive platform-only keys, and that is tested
  ([`permissions.test.ts:102-111`](../../../packages/auth/src/permissions.test.ts:102)).
- **`verifyAccessToken` is a sound verifier:** `alg` allowlist with `none` rejected
  ([`verify.ts:136-141`](../../../packages/auth/src/jwt/verify.ts:136)), issuer and `exp` required, `nbf`
  honoured, audience checked when supplied, over the exact transmitted bytes.
- **The projection is fail-closed because a completeness test exists:**
  `packages/catalog/src/capabilities.completeness.test.ts:20-32` fails the build when an admin component is
  unclassified, and the lookup checks `Object.hasOwn` first
  ([`filter-spec.ts:48-50`](../../../packages/server/src/domains/edge/filter-spec.ts:48)). Keep test and tables in
  one commit set — deleting the test inverts the default silently.
- **The role fallback is gated:** cannot be enabled under `NODE_ENV=production`
  ([`roles.ts:41-47`](../../../packages/auth/src/jwt/roles.ts:41)), the aggregate
  `urn:zitadel:iam:org:projects:roles` claim is refused
  ([`roles.ts:72-75`](../../../packages/auth/src/jwt/roles.ts:72)), both regression-tested
  ([`roles.test.ts:27-50`](../../../packages/auth/src/jwt/roles.test.ts:27)). The edge assertion verifies the
  signature before trusting any claim ([`edge-assertion.ts:133-139`](../../../packages/auth/src/edge-assertion.ts:133)).

## 5. Enforcement (make it stay fixed)

1. `packages/auth/src/permissions.test.ts` — "vocabulary is closed": every `PERMISSIONS` value classified once as
   tenant- or platform-scoped; `expect(tenantCount + platformCount).toBe(30)` (`AUTH-02`).
2. `packages/server/src/domains/auth/routes/schemas.test.ts` — `expect(staffRoleSchema.options).toEqual([...STAFF_ROLES])`
   (`AUTH-01`). Any future enum derives, then asserts.
3. CI doc gate — regenerate the permission/role table from `PERMISSIONS`/`PLATFORM_ROLES` and
   `git diff --exit-code` on `docs/` (`AUTH-01`); wire into `pnpm lint`, not a unit test.
4. `packages/auth/src/edge-assertion.test.ts` — assert a valid header/payload with signature `"!!!"` resolves to
   `{ ok: false, reason: "bad_signature" }` and never rejects (`AUTH-04`).
5. `packages/eval/src/contracts.ts` — `isPermissionKey(contract.permission)` in `validateActionContracts`, and
   `ActionContract.permission: PermissionKey`; the import-time throw is the gate (`AUTH-08`).

## 6. Not verified

- **ZITADEL is a sixth declaration.** Role keys live in ZITADEL, not this repo; the live project roles were not
  compared to `PLATFORM_ROLES`, and whether a deployment omits `ZITADEL_CLIENT_ID`/`PROJECT_ID` (which skips the
  audience check — [`verified-token.ts:38-47`](../../../packages/server/src/domains/auth/verified-token.ts:38),
  [`verify.ts:186-191`](../../../packages/auth/src/jwt/verify.ts:186)) was not measured. Checks:
  `GET /management/v1/projects/{id}/roles` on a dev instance and diff; grep the deployed env inventory.
- **Cookie-transport exploitability.** Whether the `access_token` cookie can drive a state-changing request
  depends on per-route method discipline and deployed `SameSite` (today `.localhost` only,
  [`session.ts:8`](../../../packages/client/src/auth/session.ts:8)); not exercised. Check: send a mutating verb
  with only the cookie.
- **`AUTH-04`'s end-to-end 500.** Reasoned from code, not reproduced against a running server. Check:
  `curl -H 'x-noname-assertion: <valid h.p>.!!!' /api/...` and observe 500 vs 401.
- **`README.md:61` claims "zero runtime dependencies"** while `package.json:20` declares `@noname/signing` — a wrong claim, an intended dependency, no behavioural consequence: recorded, not filed.
