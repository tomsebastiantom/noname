# AR-B3 — external agent connection identity, explicit grants and filtered MCP tools

**Status:** implemented in lane L74 (AR-B3), 2026-12-20.
**Plan:** [AGENT-RUNTIME-LANE-PLAN.md](./AGENT-RUNTIME-LANE-PLAN.md) wave 6 brief,
[AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md) §3/§4.1/§4.3,
[AR-B1-CAPABILITY-CONTEXT-CONTRACT.md](./AR-B1-CAPABILITY-CONTEXT-CONTRACT.md),
[AR-B2-FIRST-SLICE-CAPABILITIES.md](./AR-B2-FIRST-SLICE-CAPABILITIES.md),
[AR-A1-RUN-TREE-CONTRACT.md](./AR-A1-RUN-TREE-CONTRACT.md).

## Stored model

Migration `0019_external_connections.sql` adds two org-scoped tables:

- `external_connections` — one row per org + user + connection: `id`, `org_id`, `user_id`, `label`,
  `token_hash` (unique), `status` (`active`/`revoked`), `created_by`, `created_at`, optional
  `expires_at`, `revoked_at`. The plaintext credential is never stored. A status CHECK keeps
  `revoked` and `revoked_at` consistent.
- `external_connection_grants` — one explicit named capability per row (`org_id`, `connection_id`,
  `capability`), unique per connection+capability, FK to the connection with cascade delete. A CHECK
  rejects empty and wildcard (`*`) names. Zero rows means default deny. There is no wildcard and no
  inherit-all.

Each connection has a stable `external_call` run row in `run_refs` with `id = connection.id`,
`channel = 'mcp'`, `actor_user_id = userId`, `actor_agent_kind = 'external'`,
`actor_agent_id = grant_id = connectionId`, and A1's `effective_caps` snapshot derived from the
explicit grants ∩ the current registry, user permissions and MCP exposure. The connection row, its
grants and this run row are written in one transaction; replacing grants updates the grant rows and
the snapshot in one transaction.

## Credential

`nmec_` + 32 random bytes (base64url). Only the SHA-256 hex hash is persisted and looked up; the
token is returned once by `POST /api/external-connections` and never appears in list/revoke/update
responses, audit metadata or logs. This is the GitHub fine-grained PAT shape (opaque random secret,
hash-only storage, display once) rather than a second JWT/HMAC issuer; revocation is the row.

MCP accepts this credential only in `Authorization: Bearer`. A user JWT, publishable key or any
other bearer is not a connection credential: `tools/list` returns no tools and `tools/call` is 401.
There is no shared org-wide MCP token.

## HTTP lifecycle (`/api/external-connections`, no UI)

All routes require a signed-in **human** and a member of the edge-resolved org. The user is taken
from the verified token, never from a body/query/header; every operation is scoped to that owner.

- `POST /` — body `{label, expiresAt?, grants?}`; creates for the caller and returns
  `{connection, token}` (201). `grants` may be omitted/empty.
- `GET /` — own connections only, including grants/status/expiry/revocation, never the token or hash.
- `PUT /:id/grants` — owner replaces the explicit grant list `{grants: string[]}`. This is how a
grant is added or removed; a revoked connection is refused (409), another user's connection is 404.
- `DELETE /:id` — owner revokes; idempotent (first `revoked_at` wins); another user's connection is 404.

All four responders validate their payloads through `parseWire` against the
`externalConnection*ResponseSchema` descriptors (`http/contract.ts`), with dates projected to ISO
strings by `externalConnectionDtoOf`. The `external-connections` domain is listed in
`CONTRACTED_DOMAINS`, so a future route in this domain without a parsed response fails the contract
census before it can reach a client.

Grant validation (create and replace) rejects malformed/wildcard names, unknown capabilities,
`internal`-only exposure, a required permission the user does not currently hold, and a capability
whose extension is not installed ("disabled" in this codebase). Exposure is read from the current
registry definition on every write, never from a set cached at service construction, so capabilities
registered after the service is built (for example the forms capabilities that bootstrap mounts
later) are grantable immediately. User permissions for grant writes and MCP use are read server-side
from the user's current ZITADEL project roles through the same `projectAuthorizationPermissions`
source B1 uses for live revocation; this is bounded by the existing 30-second project-role cache.
Lifecycle audit actions are
`external_connection.created/revoked/grants_updated` with user, connection id, label and grants only.
`DELETE` and `PUT /:id/grants` validate the connection id as a UUID and answer 404 for malformed ids.
Grant replacement rechecks that the locked connection is still active inside the store transaction
and raises `EXTERNAL_CONNECTION_REVOKED` (409) if a concurrent revoke won; revoke returns whether
this call won its CAS so only the winning call writes the revocation audit row.

## MCP authority and filtering

The MCP endpoint remains `/api/mcp` (streamable HTTP, JSON responses). `initialize`, `ping` and
notifications are unchanged. Tool methods require a valid active, unexpired connection for the
request's org:

- `tools/list` — the registry filtered to **explicit connection grant ∩ MCP exposure
  (`external`/`public`, never `internal`) ∩ current user permission ∩ extension availability**.
  Missing/invalid/revoked/expired/cross-org connection, unavailable permission lookup, or no
  permission yields `{tools: []}` (default deny).
- `tools/call` — no valid connection is 401; a known capability that is not granted, not externally
  exposed, not currently permitted, or extension-disabled is 403 and never executes; unknown is 404.
  An allowed call executes through the single `invokeCapabilityForRun` seam with
  `actor = {userId, agent:{kind:"external", id: connectionId}, grantId: connectionId, channel:"mcp"}`
  and the connection's `external_call` run position, and `surface: "mcp"`. The shared seam still
  enforces the A1 snapshot, live user permission, extension gate, resource `authorize`, command
  idempotency, handler and audit. `HTTP /api/capabilities` user behavior is unchanged.

Tool-name resolution is total: a malformed name (for example `foo` or whitespace) is answered as a
JSON-RPC invalid-params error, never a non-JSON-RPC 500/400. Pre-identity MCP denials are counted
through the unaudited-denial metric rather than written to the tenant evidence chain. A failed
current-permission lookup fails closed: `tools/list` returns no tools and `tools/call` answers 503
with an audited denial. An extension that becomes unavailable is omitted from the list and its call
is 403.

Revocation, expiry, grant removal and loss of the user's permission take effect on the next list or
call: the connection row/grants are read every request and the run's live check re-reads current
permissions (the same role-cache bound). No MCP sessions or server-side token cache are kept.

## Audit and idempotency attribution

Capability call audit events keep one `capability.call` action; the evidence metadata carries the
prepared actor and run, and for an external actor additionally names `connectionId`, `userId` and
`channel`. The run id is the connection id, so command idempotency hashes the actor, grant and
connection/run: a retry on the same connection replays, while the same key on another
connection/user is a 409 conflict, never a cross-connection replay. No token or token hash is part
of any audit/idempotency record.

## Boundaries

- No B3 UI. No C2/F1 changes, no release eval/Evidence changes, no new model gateway path.
- Direct external capability calls do not consume model tokens; this lane creates no budget
  envelope. The `external_call` row is the F1 rate/quota attribution key; a policy-backed envelope
  can be added when F1 defines one.
- The per-connection session run is intentional: per-call rows would change the run id in the
  idempotency hash and turn a retry into a conflict. A future per-call child can be added under the
  session run without changing the connection/grant tables.
- No credential rotation route or label update route in this slice; grant replacement and
  revocation are provided. Rate limiting on management routes is F1/limiter scope.
