# F3 — MCP endpoint over the capability registry

**Status: implemented on `lane/L12`, NOT MOUNTED.** The endpoint is dead code until the bootstrap and edge handoff in
§4 lands; do not describe F3 as built before then. Backlog row:
[RFC-BACKLOG-VERIFIED](../2026-12-04/RFC-BACKLOG-VERIFIED.md) F3. Owning RFC:
[RFC-AGENTIC-OPERATING-LAYER](../2026-11-23/RFC-AGENTIC-OPERATING-LAYER.md) §5 and P1.

**Review round 2 (spec + standards) folded in:** token↔org membership binding (P0), one actor resolver, command
`Idempotency-Key` restored, one advertised protocol revision, silent catches reported, pre-identity denials counted
instead of written to the audit chain, and the P2 list below.

## 1. What was missing and why this shape

`grep -r "/mcp"` returned nothing on `8083e99b`. Three facts combined into the gap: (a) the capability registry held
`handler/kind/permission/extension/publicAccess` and nothing a client could read; (b) the HTTP route owned its
authorization sequence inline, so any second transport would have copied it; (c) capability input schemas lived only
inside handler closures, so a tool list could only have been written by hand — a second catalogue.

The capability registry was built for the first-party browser, which already knows the action→capability mapping
(`packages/catalog/src/action-contracts.ts`); an external agent reverses both assumptions: the server is the source of
truth for the tool surface, and there are two transports. So the tool descriptor travels *with the capability*
(the name is the registry key) and the policy sequence moved into one shared function. A smaller patch — a `/api/mcp`
route with its own schema table and its own permission checks — is exactly two sources of truth.

The identity seam was the second root cause, found by review: identity was ambient (`getOrgId`/`getUserId` read
independently by each transport, a token never bound to the resolved org, a verified token subject and a signed header
allowed to disagree). It is now one resolver inside the shared invocation.

## 2. Decisions

| # | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| D1 | Tool catalogue | hand-written table · Mastra agent tools · capability registry | **capability registry** | Official MCP TS SDK `registerTool` also keeps one registry; agent tools are drafts, not the tenant's permissioned capabilities | delete `domains/mcp` |
| D2 | Input schemas | copy JSON Schema · exported map · generate from the handler's Zod object | **generated (`capabilityToolDescriptor`, `z.toJSONSchema` `io:"input"`)** | Same precedent as `domains/workflows/capabilities.ts`: published schema and parser cannot drift. The descriptor type is transport-neutral and lives with the capability contract; `@noname/contracts/mcp` only validates the wire shape, so a vertical never imports a transport module | drop `tool` from descriptors |
| D3 | Transport | HTTP+SSE (2024-11-05) · streamable HTTP (2025-06-18) · stdio | **streamable HTTP, JSON responses, stateless** | HTTP+SSE is superseded; stdio is impossible for a hosted multi-tenant API; sessions need shared storage this lane cannot add | unmount |
| D4 | SDK | add `@modelcontextprotocol/sdk` · hand-written subset against a pinned contract | **hand-written subset** | SDK is only transitive via `@mastra/core` (lockfile/root install is integrator-only); four methods suffice | swap transport module later |
| D5 | Advertised revisions | echo 2025-11-25/2025-03-26 · advertise only what is implemented | **only 2025-06-18**; another requested revision is answered with it | The server implements neither 2025-11-25's task/UI extensions nor 2025-03-26's batching (batching is rejected), so echoing them over-claims. Spec allows answering with "another version it supports" | widen the constant + implement the delta |
| D6 | Identity and org binding | trust the host · trust the token · compare membership | **one resolver + org-scoped membership** | The actor is `verifiedUserId(c) ?? getUserId(c)`; token and signed header must agree (401 otherwise). The actor must then hold project authorizations **in the resolved org** (the org-scoped lookup the service-account guard uses; IdP org = app tenant). A tenant-A token on tenant-B's host has no row → 403, handler never runs. Fails closed if the lookup errors | drop the check |
| D7 | Denial mapping | 200 `isError` · JSON-RPC error with 200 · status-bearing protocol error | **JSON-RPC error + the decided status** | 401/−32001, 403/−32002 (permission, membership **and resource authorization**), 409/−32009 (idempotency conflict), 503/−32003, else 400/404/−32602. A resource the caller cannot see is 403 with a generic message; the check is bracketed so it never discloses whether the row exists | change the mapper |
| D8 | Command idempotency | session · require `_meta` always · derive from content | **client key, or derived for an identified actor only** | HTTP requires `Idempotency-Key` (the fallback to the request id was a bug: it made the required branch unreachable and let a missing header double-execute). MCP accepts `_meta["noname/idempotency-key"]`, otherwise derives `mcp:sha256(org+actor+capability+arguments)`; an **anonymous** command must name its key, because two anonymous callers with identical content are different callers. The request hash keeps the pre-extraction `{ input }` shape, so rows written before the deploy still match their retry (no drain window) | require `_meta` always |
| D9 | Audit | none · per-transport calls · one sink at the shared invocation | **one sink, fire-and-forget** | Neither transport decides what is recorded. Rows exist for **identified** actors; a denial before identity increments `noname_capability_denials_total{surface}` instead of appending to the per-org tamper-evident chain (a public endpoint must not let anyone add chain rows and inline lock latency). The sink is not awaited on the response path; a sink absent in production is reported at transport registration (boot), and a failing sink is counted | unset the sink |
| D10 | Origin validation | hostname only · full origin | **full `scheme://host[:port]`** | The MCP transport requires origin validation; comparing hostnames accepts a different scheme/port. Expected origin comes from `x-forwarded-host`/`x-forwarded-proto` for an edge request (trustworthy only because `orgMiddleware` rejects unsigned production traffic first) or the request URL for a direct call; a missing `Origin` is allowed for non-browser clients | relax the comparison |
| D11 | Descriptor validation | runtime 500 · boot check | **boot check naming the capability** | A malformed descriptor is a boot error; `properties` must be an object and `required` an array of strings, and the error names the capability | none needed |

## 3. Wire contract (added, additive)

`packages/contracts/src/mcp.ts` (subpath `@noname/contracts/mcp`, like the existing `edge`/`workflows` subpaths; barrel
untouched): JSON-RPC 2.0 envelopes, `initialize` params/result, tool descriptor/tool/call params/result,
`MCP_ERROR_CODES` (`-32001/-32002/-32003/-32009` in the implementation-defined range),
`MCP_SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18"]`, `MCP_ENDPOINT_PATH = "/api/mcp"`, `negotiateProtocolVersion`.
No capability name appears in it.

Transport facts:

- `POST /api/mcp` (and `/api/mcp/`, which the edge also matches); `Content-Type: application/json`; a JSON-RPC
  response per request (no SSE stream).
- Notification (no `id`) → `202` and no body; batch arrays → invalid request (removed in 2025-06-18).
- `Origin`, when present, must equal the full served origin; absent is allowed (non-browser clients).
- `MCP-Protocol-Version`, when present, must be `2025-06-18`; another value is `400`.
- `GET`/`DELETE`/`PUT` → `405` with `Allow: POST`; a deeper path under the mount → `404`.
- `tools/list` is `registry.names()`; a capability without a `tool` descriptor is listed with
  `{type:"object", additionalProperties:true}` and still validates through its own parser.
- `tools/call` result: one `text` content block containing the JSON result. Handler failures are `isError: true`
  results (the MCP convention that lets a model correct itself), except input validation (400) → `-32602`.

## 4. Handoff (hot files the lane must not edit — **nothing is live until these land**)

**`packages/server/src/bootstrap.ts`** — replace lines 851–861 and extend two imports:

```ts
// imports
import {
  capabilityEntries,
  createCapabilityIdempotencyStore,
  createCapabilityRegistry,
  createEvidenceCapabilityAudit,
  registerCapabilityRoutes,
} from "./domains/capabilities";
import { createMcpRoutes, MCP_ENDPOINT_PATH } from "./domains/mcp";

// lines 851–861
const capabilities = createCapabilityRegistry(capabilityEntries(commerce.capabilities));
// One store and one audit sink for both transports: the MCP call and the HTTP call must use the
// same idempotency table and write the same evidence action (F3).
const capabilityIdempotency = createCapabilityIdempotencyStore(db);
const capabilityAudit = createEvidenceCapabilityAudit((input) => evidence.service.audit(input));
const capabilityRoutes = new Hono();
registerCapabilityRoutes(
  capabilityRoutes,
  capabilities,
  docs.service.tenantSettings,
  capabilityIdempotency,
  { isExtensionInstalled, audit: capabilityAudit },
);
app.route("/api/capabilities", capabilityRoutes);
// The path constant is the one source: the mount and the edge pattern derive from it.
app.route(
  MCP_ENDPOINT_PATH,
  createMcpRoutes({
    registry: capabilities,
    tenantSettings: docs.service.tenantSettings,
    idempotency: capabilityIdempotency,
    isExtensionInstalled,
    audit: capabilityAudit,
  }),
);
```

**`packages/workers/src/routes/route-manifest.ts`** — after the capability entries, deriving the pattern from the
constant and allowing the trailing slash:

```ts
import { MCP_ENDPOINT_PATH } from "@noname/contracts/mcp";
// ...
  // --- MCP endpoint: anonymous-capable (publishable-key tools); the caller's bearer token is
  //     forwarded so the origin can enforce actor permissions and org membership. ---
  {
    method: POST,
    pattern: new RegExp(`^${MCP_ENDPOINT_PATH}/?$`),
    public: true,
    optionalAuth: false, // forwards Authorization; the origin verifies it
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
```

**`packages/workers/src/routes/proxy.ts`** — beside the `idempotency-key` forward; the proxy rebuilds headers, so all
three are otherwise dropped:

```ts
      const protocolVersion = c.req.header("mcp-protocol-version");
      if (protocolVersion) headers.set("mcp-protocol-version", protocolVersion);
      // The MCP origin check compares the full public origin; the edge owns the public identity.
      const forwardedHost = c.req.header("x-forwarded-host") ?? c.req.header("host");
      if (forwardedHost) headers.set("x-forwarded-host", forwardedHost);
      headers.set("x-forwarded-proto", new URL(c.req.url).protocol.replace(":", ""));
```

## 5. Exact live walk (coordinator, after merge + mount, stack from the merged SHA)

1. `http://127.0.0.1:3100/health` → 200; `/ready` all true.
2. Sign in at `http://yogastore.localhost:5173` as the tenant admin (or a `commerce:viewer` user) and copy the bearer.
3. `initialize` through the edge:

```powershell
$init = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"walk","version":"1.0.0"}}}'
Invoke-RestMethod -Method Post -Uri "http://yogastore.localhost:5173/api/mcp" `
  -Headers @{ "Content-Type"="application/json"; "Accept"="application/json, text/event-stream"; "Authorization"="Bearer $env:NONAME_WALK_TOKEN" } `
  -Body $init | ConvertTo-Json -Depth 8
```

   Expect `protocolVersion 2025-06-18`, `capabilities.tools.listChanged=false`; `initialize` with `2025-11-25` answers
   `2025-06-18` (it implements neither extension).
4. `tools/list` → 18 tools; each `commerce.*` carries the generated schema (e.g. `commerce.orders.cancel` requires
   `orderId/expectedRevision/reason`), and the ten `forms.*` carry the generic object schema until the forms lanes
   declare theirs.
5. `tools/call` `commerce.orders.search` `{"limit":5}` as the signed-in operator → `result.content[0].text` is
   `{items,nextCursor}` for the host's org; a command (`commerce.orders.cancel`) executes once and a retried identical
   call replays.
6. Denied call: repeat step 5 as a `customer` token → **HTTP 403**, body `{"jsonrpc":"2.0","id":2,
   "error":{"code":-32002,"message":"Forbidden"}}` — not a 200 tool result.
7. Org binding: send a valid token for tenant A to tenant B's host → **403** (`Forbidden`), handler not run, audit row
   `denied` with reason "actor is not a member of the resolved organization".
8. Unknown tool → `200` with `error.code -32602` (the shared denial status 404 is rendered as invalid params, see §6).
9. Audit: `GET /api/evidence/audit?subjectType=capability&subjectId=commerce.orders.search` as the admin
   (`audit:read`) shows `capability.call` rows with `metadata.surface:"mcp"`, `outcome:"allowed"` for step 5, and
   `"denied"` for steps 6–7 with the actor. An unauthenticated 401 in step 6's variant adds **no** chain row (counter
   only). `POST /api/capabilities/commerce.orders.search` once shows a `surface:"http"` row with the same actor/org.

## 6. Known limits

- **Unknown capability over MCP is HTTP 200 with `error.code -32602`** (a JSON-RPC protocol error, per the JSON-RPC
  convention); the decision's status (404) is preserved in the shared denial, not in the HTTP status.
- **A pre-identity denial is counted, not audited**: `noname_capability_denials_total{surface}`. Identified denials are
  chain rows.
- **Caller-blind idempotency is closed by policy, not by a nonce**: an anonymous command must supply
  `_meta["noname/idempotency-key"]`; an identified actor's key is derived from actor + content.
- **No `WWW-Authenticate` header on 401.** The MCP authorization guidance expects a challenge on 401; this endpoint
  reuses the edge identity, which has no bearer-discovery flow to advertise.
- **The endpoint is dead code until §4 lands** (bootstrap mount + edge policy + proxy headers). No live claim is made
  for F3 before then.
- `forms.*` tool descriptors are owned by the forms lanes (L5 `forms-capture`, L11 `forms-distribution`); their Zod
  schemas exist, so declaring `capabilityToolDescriptor(...)` in `domains/forms/capabilities.ts` and
  `capture-capabilities.ts` is a small change in their files, outside this lane's write scope.
- Org membership requires `ZITADEL_PROJECT_ID` and fails closed: an unset project id or an unreachable IdP denies
  actor calls (the availability/security trade is recorded in D6). A **platform-operator** token acting on a tenant org
  has no tenant-project membership and is refused; platform work belongs to the platform routes.
- No `Cache-Control`/rate limit of its own: the endpoint inherits the edge's limits. The unauthenticated denial counter
  is the only per-request cost it adds without a chain write.
- No SSE stream, no `Mcp-Session-Id`, no resumability, no MCP tasks extension: the transport allows a stateless server
  and a session store is a deployment-shaped piece this lane cannot add.
- The origin check compares the full public origin; a browser-based MCP client behind an edge that does not forward
  `x-forwarded-host`/`x-forwarded-proto` is refused — the proxy handoff forwards them.
