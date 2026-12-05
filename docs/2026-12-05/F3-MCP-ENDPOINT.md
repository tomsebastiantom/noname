# F3 — MCP endpoint over the capability registry

**Status:** implemented on `lane/L12` (base `8083e99b`), awaiting the bootstrap/edge handoff and the coordinator's
merge gates. **Backlog row:** [RFC-BACKLOG-VERIFIED](../2026-12-04/RFC-BACKLOG-VERIFIED.md) F3.
**Owning RFC:** [RFC-AGENTIC-OPERATING-LAYER](../2026-11-23/RFC-AGENTIC-OPERATING-LAYER.md) §5 ("MCP server"), P1 exit
test ("Claude builds a 2-step automation against a real tenant, with a human approval step").

## 1. What was actually missing

`grep -r "/mcp"` returned nothing on the base: no transport, no protocol version, no tool list, no test. The RFC
proposed exposing `domains/agent/tools.ts` because it happened to carry `name/description/schema/execute`. That is the
wrong seam: the agent tool registry is Mastra's execution list for drafts, while the RFC's own rule is that *tools are
capabilities, permission-checked, idempotent, tenant-scoped*. A surface built on the Mastra list would have needed a
fresh authorization path and would not have covered the eight commerce capabilities the tenant already uses.

**Mechanism.** Three facts combined into the gap: (a) the capability registry stored `handler/kind/permission/
extension/publicAccess` and nothing a client could read; (b) the HTTP route owned authorization *inline*, so any second
transport would have copied it; (c) capability input schemas lived only inside handler closures, so a tool list could
only have been written by hand — a second catalogue.

**Why it existed.** The capability registry was built for the browser: the client already knows the action→capability
mapping in `packages/catalog/src/action-contracts.ts`, so the server never needed to publish schemas. An external agent
reverses that assumption — the server *is* the only source of the tool surface — and the old shape had no place to put
it.

**Why this shape fixes it.** The tool descriptor travels *with the capability definition* (so names and schemas are the
capability's own), and the authorization sequence moved into one function both transports call (so "same policy, same
audit" is structural, not a promise). A smaller patch — a `/api/mcp` route with its own schema table — is exactly the
drift the requirement forbids: two catalogues and two policies that can disagree silently.

## 2. Decisions

| # | Decision | Options considered (OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| D1 | Tool catalogue source | (a) hand-written MCP tool table; (b) the Mastra agent tool registry; (c) the capability registry | **c** | The official MCP TypeScript SDK's `McpServer.registerTool` also keeps one registry as the only list; (b) is a different execution surface (drafts, not tenant capabilities) and (c) already owns every policy the transport must enforce | delete `domains/mcp` |
| D2 | Input schemas | (a) copy JSON Schema per tool; (b) export a schema map; (c) generate from the handler's Zod object | **c** | Same precedent as `domains/workflows/capabilities.ts` (workflow step params are generated from the validator's schema). Zod 4 `toJSONSchema(schema, {io:"input"})` means the parsed and published schemas cannot diverge; a rename reaches the tool list with no second edit | revert the `tool` field on the descriptor |
| D3 | Transport | (a) HTTP+SSE (2024-11-05); (b) streamable HTTP (2025-06-18); (c) stdio | **b** | The spec superseded HTTP+SSE with streamable HTTP; stdio is a local-process transport a hosted multi-tenant API cannot offer. Stateless JSON responses are allowed by the transport and avoid a session store | unmount the route |
| D4 | SDK use | (a) add `@modelcontextprotocol/sdk`; (b) hand-written subset against the pinned wire contract | **b** | The SDK is present only as a transitive dependency of `@mastra/core` (lockfile, not a declared dependency); feature lanes may not edit the root install. The four methods needed are `initialize`, `tools/list`, `tools/call`, `ping`, plus notification acknowledgement | swap the transport module for the SDK when it is promoted |
| D5 | Protocol revision | 2024-11-05 / 2025-03-26 / 2025-06-18 / 2025-11-25 | **2025-06-18**, echoed if the client asks for 2025-11-25/2025-03-26, else pinned | 2025-06-18 is the revision that defines streamable HTTP and removed batching; 2025-11-25 adds task/UI extensions this server does not implement, so echoing it would over-claim | change one constant in `@noname/contracts/mcp` |
| D6 | Authorization | (a) a new MCP credential; (b) reuse the edge identity (publishable key or bearer/edge-signed actor) | **b** | RFC §6: "the capability permission check uses the *acting user's* session, not the agent's". The MCP transport forwards the caller's bearer token; the origin verifies it and runs `denyUnless`, exactly as `POST /api/capabilities/:capability` does. Org comes from the edge-resolved host, never from tool arguments | remove the route |
| D7 | Denied calls | (a) 200 with `{isError:true}`; (b) JSON-RPC error object with 200; (c) JSON-RPC error object with 401/403 | **c** | The requirement is explicit, and 401/403 is also what the MCP authorization guidance expects from the HTTP layer; `-32001/-32002` (implementation-defined range) keep the reason machine-readable | change the mapping |
| D8 | Command idempotency | (a) require a session; (b) require `_meta` key; (c) derive from content, allow `_meta` override | **c (+ override)** | A derived key hashes org+actor+capability+arguments, so a retried transport call replays, two callers never share a replay, and no shared session store is needed (multi-replica safe). `_meta["noname/idempotency-key"]` mirrors the HTTP header when a client wants to choose | keep sessions later if a client needs them |
| D9 | Audit | (a) none; (b) per-transport audit calls; (c) one sink at the shared invocation | **c** | Two transports cannot record different things because neither decides what is recorded. The adapter writes one evidence action `capability.call` with `surface/outcome/status` in metadata, so the existing tamper-evident chain answers "who called which capability over which surface" | unset the sink (calls still audited by their domains) |

## 3. Wire contract (added, additive)

`packages/contracts/src/mcp.ts` (subpath `@noname/contracts/mcp`, like the existing `edge`/`workflows` subpaths — the
barrel is untouched): JSON-RPC 2.0 request/response/error envelopes, `initialize` params/result, tool descriptors and
tool call params/result, `MCP_ERROR_CODES`, `MCP_SUPPORTED_PROTOCOL_VERSIONS`, `MCP_ENDPOINT_PATH = "/api/mcp"`.
No capability name appears in it.

Transport facts:

- `POST /api/mcp`, `Content-Type: application/json`; a JSON-RPC response per request (no SSE stream).
- Notification (no `id`) → `202` and no body; batch arrays → invalid request (removed in 2025-06-18).
- `Origin`, when present, must match the request host; absent is allowed (non-browser clients).
- `MCP-Protocol-Version`, when present, must be supported; absent is treated as the 2025-03-26 baseline, as the spec
  instructs. `GET`/`DELETE`/`PUT` → `405` with `Allow: POST`.
- `tools/list` is `registry.names()`; a capability without a `tool` descriptor is listed with
  `{type:"object", additionalProperties:true}` and still validates through its own parser.
- `tools/call` result: one `text` content block containing the JSON result. Handler failures are `isError: true`
  results (the MCP convention that lets a model correct itself), except input validation (400) which is `-32602`.

## 4. Handoff (hot files the lane must not edit)

**`packages/server/src/bootstrap.ts`** — replace lines 851–861, and extend the two imports:

```ts
// line 27–32
import {
  capabilityEntries,
  createCapabilityIdempotencyStore,
  createCapabilityRegistry,
  createEvidenceCapabilityAudit,
  registerCapabilityRoutes,
} from "./domains/capabilities";
import { createMcpRoutes } from "./domains/mcp";

// lines 851–861, replacing the two inline constructions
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
app.route(
  "/api/mcp",
  createMcpRoutes({
    registry: capabilities,
    tenantSettings: docs.service.tenantSettings,
    idempotency: capabilityIdempotency,
    isExtensionInstalled,
    audit: capabilityAudit,
  }),
);
```

**`packages/workers/src/routes/route-manifest.ts`** — after the two capability entries (around line 311):

```ts
  // --- MCP endpoint: anonymous-capable (publishable-key tools), and the caller's bearer token is
  //     forwarded so the origin can enforce actor permissions through the same capability policy ---
  {
    method: POST,
    pattern: /^\/api\/mcp$/,
    public: true,
    optionalAuth: false,
    orgFrom: "host",
    stripOrg: "none",
    resolveSlug: false,
    forwardSessionId: false,
  },
```

**`packages/workers/src/routes/proxy.ts`** — beside the `idempotency-key` forward (around line 311), because the proxy
rebuilds headers and would otherwise drop the negotiated revision:

```ts
      const protocolVersion = c.req.header("mcp-protocol-version");
      if (protocolVersion) headers.set("mcp-protocol-version", protocolVersion);
```

## 5. Exact live walk (coordinator, after merge, stack from the merged SHA)

1. `http://127.0.0.1:3100/health` → 200; `/ready` all true.
2. Sign in to `http://yogastore.localhost:5173` as the tenant admin and copy the access token from the browser session
   (or mint one for a `commerce:viewer` user). The origin accepts `Authorization: Bearer …` on `/api/mcp`; through the
   edge the token is forwarded because the route is `optionalAuth: false`.
3. `initialize` through the edge origin (PowerShell; `Accept` documents the transport the client speaks):

```powershell
$init = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"walk","version":"1.0.0"}}}'
Invoke-RestMethod -Method Post -Uri "http://yogastore.localhost:5173/api/mcp" `
  -Headers @{ "Content-Type"="application/json"; "Accept"="application/json, text/event-stream"; "Authorization"="Bearer $env:NONAME_WALK_TOKEN" } `
  -Body $init | ConvertTo-Json -Depth 8
```

   Expected: `protocolVersion 2025-06-18`, `capabilities.tools.listChanged=false`, `serverInfo.name=noname`.
4. `tools/list` → the eight `commerce.*` names plus the ten `forms.*` names (18 tools), each `commerce.*` carrying the
   generated schema (e.g. `commerce.orders.cancel` requires `orderId/expectedRevision/reason`).
5. `tools/call` as the signed-in operator, org from the storefront host:

```powershell
$call = '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"commerce.orders.search","arguments":{"limit":5}}}'
Invoke-RestMethod -Method Post -Uri "http://yogastore.localhost:5173/api/mcp" -Headers $headers -Body $call |
  ConvertTo-Json -Depth 8
```

   Expected: `result.content[0].text` is the parsed `{items,nextCursor}` for the walk's org; the order visible in
   Admin → Orders is in the list.
6. Denied call: repeat step 5 with a `customer` token (no `commerce:orders_view`). Expected HTTP **403**, body
   `{"jsonrpc":"2.0","id":2,"error":{"code":-32002,"message":"Forbidden"}}` — not a 200 tool result.
7. Org scoping: send `arguments.orgId` of another tenant with the walk token. Expected: the call is answered for the
   host's org (the argument is inert), and `tools/call` on a capability the token lacks is denied.
8. Audit parity: `GET /api/evidence/audit?subjectType=capability&subjectId=commerce.orders.search` as the admin
   (needs `audit:read`) shows `action:"capability.call"` rows with `metadata.surface:"mcp"` for step 5,
   `outcome:"allowed"`, and `outcome:"denied"` on the 403 of step 6. Post the equivalent HTTP capability call
   (`POST /api/capabilities/commerce.orders.search`) once; the same query shows a `metadata.surface:"http"` row with
   the same actor and organization — the parity evidence.

## 6. Known limits

- `forms.*` capabilities publish the generic object schema until their owning lane declares a `tool` descriptor;
  they are listed (parity of names) and still validate through their own Zod parser.
- No SSE stream, no `Mcp-Session-Id`, no resumability: the transport allows a stateless server, and a session store is
  the deployment-shaped piece this lane cannot add (multi-replica storage + sticky routing).
- No MCP tasks extension, prompts or resources: the product surface is capabilities, and inventing a second one was
  rejected in D1.
- The walk requires a bearer token; a browser-only session is forwarded by the edge as an `Authorization` header only
  when the proxy forwards it (`optionalAuth: false`, per the handoff), which step 2 records.
