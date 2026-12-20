import { randomUUID } from "node:crypto";
import {
  MCP_ENDPOINT_PATH,
  MCP_ERROR_CODES,
  MCP_IDEMPOTENCY_META_KEY,
  MCP_PROTOCOL_VERSION_HEADER,
  MCP_SERVER_INFO,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  mcpInitializeParamsSchema,
  mcpInitializeResultSchema,
  mcpJsonRpcErrorResponseSchema,
  mcpJsonRpcRequestSchema,
  mcpJsonRpcResultSchema,
  mcpToolCallParamsSchema,
  mcpToolCallResultSchema,
  negotiateProtocolVersion,
} from "@noname/contracts/mcp";
import { type Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { bearerToken } from "../../../kernel/auth/http/token-source";
import { DomainError } from "../../../kernel/errors/domain-error";
import { recordUnauditedCapabilityDenial } from "../../../kernel/runtime/metrics";
import {
  noteRuntimeBackoff,
  type RuntimeLease,
  type TenantRuntimeLimiter,
} from "../../../kernel/runtime/redis-limiter";
import { requestOrigin } from "../../../platform/http/request-origin";
import { logLine } from "../../../platform/logger";
import { getOrgId } from "../../../platform/org";
import { noteSwallowed } from "../../../platform/swallowed";
import {
  type CapabilityCallAudit,
  type CapabilityCurrentPermissions,
  type CapabilityIdempotencyStore,
  type CapabilityRegistry,
  type CapabilityRunAuthority,
  invokeCapabilityForRun,
  projectAuthorizationPermissions,
} from "../../capabilities";
import { recordCapabilityCall } from "../../capabilities/audit";
import {
  checkExternalCapability,
  externalActorForConnection,
  externallyVisibleCapabilities,
} from "../../external-connections/authority";
import { isExternalConnectionCredential } from "../../external-connections/token";
import type { ResolvedExternalConnection } from "../../external-connections/types";
import { capabilityTools } from "../tools";

/**
 * The MCP endpoint: streamable HTTP, JSON responses (F3/AR-B3).
 *
 * Why this shape:
 * - **Connection-scoped tools.** `tools/list` is the registry filtered to the caller's explicit connection grants,
 *   MCP exposure and current user permissions. No connection means no tools; there is no org-wide MCP bearer.
 * - **One authorization path.** `tools/call` runs through `invokeCapabilityForRun`, the same seam as internal agents:
 *   A1 run snapshot, live user permission, resource authorization, idempotency and audit are that seam's decisions.
 *   This transport adds the connection/live-grant/exposure checks and renders denials as JSON-RPC errors.
 * - **Stateless.** No `Mcp-Session-Id` is issued; each connection's `external_call` run row is its stable session,
 *   which keeps command idempotency bound to connection/run without server-side MCP sessions.
 * - **No SDK dependency.** The four methods are implemented against the pinned wire contract in
 *   `@noname/contracts/mcp`.
 */
export type McpRouteDeps = {
  registry: CapabilityRegistry;
  idempotency?: CapabilityIdempotencyStore;
  isExtensionInstalled?: (orgId: string, extension: string) => Promise<boolean>;
  audit?: CapabilityCallAudit;
  /**
   * AR-B3: the external connection credential resolver. Absent means default deny (no tools, no calls). The bearer
   * must carry an `nmec_` credential; a user JWT or publishable key is not a connection credential on this surface.
   */
  externalConnections?: {
    resolve(credential: string): Promise<ResolvedExternalConnection | null>;
  };
  /** AR-B3: current user permissions; defaults to the same ZITADEL role read B1 live revocation uses. */
  currentPermissions?: CapabilityCurrentPermissions;
  /** AR-B3: A1's stored run authority read, required by the shared run seam. Absent denies calls (503). */
  runAuthority?: CapabilityRunAuthority;
  /**
   * AR-F1: the shared tenant runtime limiter. Every `tools/call` for a B3 connection acquires the
   * org's MCP-channel lease + rate token before the capability seam; a denial answers 429 with
   * `Retry-After` and never executes the capability.
   */
  runtime?: Pick<TenantRuntimeLimiter, "acquire">;
};

const INSTRUCTIONS =
  "Authenticate with an external connection credential. tools/list shows only the capabilities explicitly " +
  "granted to that connection and permitted for its user. Call tools/call with the capability name and its " +
  `arguments. Commands accept \`_meta["${MCP_IDEMPOTENCY_META_KEY}"]\`; an identical retried call otherwise replays.`;

type JsonStatus = 200 | 400 | 401 | 403 | 404 | 405 | 409 | 415 | 429 | 503;

function answer(c: Context, id: string | number, value: unknown): Response {
  return c.json(
    mcpJsonRpcResultSchema.parse({ jsonrpc: "2.0", id, result: value }),
    200 as ContentfulStatusCode,
  );
}

function fail(
  c: Context,
  id: string | number | null,
  code: number,
  message: string,
  status: JsonStatus = 200,
): Response {
  return c.json(
    mcpJsonRpcErrorResponseSchema.parse({
      jsonrpc: "2.0",
      id,
      error: { code, message },
    }),
    status as ContentfulStatusCode,
  );
}

/**
 * An `Origin`, when present, must equal the origin the request was served under — scheme, host and port. Browsers
 * always send it; the MCP transport requires origin validation so a malicious page cannot drive a local endpoint
 * (DNS rebinding). A missing `Origin` is allowed: non-browser MCP clients do not send one, and there is no browser
 * context to bind.
 */
function originRefused(c: Context): boolean {
  const origin = c.req.header("origin")?.trim();
  if (!origin) return false;
  const expected = requestOrigin(c);
  if (!expected) return false;
  try {
    return new URL(origin).origin.toLowerCase() !== expected;
  } catch (cause) {
    noteSwallowed("capabilities.mcp#origin", cause);
    return true;
  }
}

/** Map a shared denial onto the JSON-RPC error that answers with the same status. */
function denialFailure(
  c: Context,
  id: string | number,
  denial: { status: number; message: string },
) {
  if (denial.status === 401) return fail(c, id, MCP_ERROR_CODES.unauthorized, denial.message, 401);
  if (denial.status === 403) return fail(c, id, MCP_ERROR_CODES.forbidden, denial.message, 403);
  if (denial.status === 409) return fail(c, id, MCP_ERROR_CODES.conflict, denial.message, 409);
  if (denial.status === 503) return fail(c, id, MCP_ERROR_CODES.unavailable, denial.message, 503);
  return fail(c, id, MCP_ERROR_CODES.invalidParams, denial.message, 200);
}

type ConnectionResolution =
  | { ok: true; connection: ResolvedExternalConnection }
  | { ok: false; unavailable: boolean };

async function resolveConnection(c: Context, deps: McpRouteDeps): Promise<ConnectionResolution> {
  if (!deps.externalConnections) return { ok: false, unavailable: false };
  const credential = bearerToken(c);
  if (!isExternalConnectionCredential(credential)) return { ok: false, unavailable: false };
  try {
    const connection = await deps.externalConnections.resolve(credential);
    if (!connection) return { ok: false, unavailable: false };
    const orgId = getOrgId(c)?.trim();
    // The credential is for one tenant; a token presented through another tenant's host is not a connection here.
    if (!orgId || connection.orgId !== orgId) return { ok: false, unavailable: false };
    return { ok: true, connection };
  } catch (cause) {
    noteSwallowed("capabilities.mcp#connection", cause);
    return { ok: false, unavailable: true };
  }
}

async function currentPermissionsFor(
  deps: McpRouteDeps,
  orgId: string,
  connection: ResolvedExternalConnection,
): Promise<readonly string[] | null> {
  try {
    const read = deps.currentPermissions ?? projectAuthorizationPermissions;
    return await read(orgId, externalActorForConnection(connection));
  } catch (cause) {
    noteSwallowed("capabilities.mcp#permissions", cause);
    return null;
  }
}

export function createMcpRoutes(deps: McpRouteDeps): Hono {
  // A production deployment that forgot the sink should be visible at boot, not silently unaudited.
  if (!deps.audit && process.env.NODE_ENV === "production") {
    logLine("warn", "capabilities.audit.missing", {
      detail:
        "no capability audit sink is wired; capability calls are not recorded in the evidence chain",
      surface: "mcp",
    });
  }
  const routes = new Hono();

  const emitExternalDenial = async (input: {
    orgId: string;
    requestId: string;
    connection: ResolvedExternalConnection;
    capability: string;
    status: number;
    reason: string;
  }) => {
    await recordCapabilityCall(deps.audit, {
      orgId: input.orgId,
      actorId: input.connection.userId,
      capability: input.capability,
      surface: "mcp",
      outcome: "denied",
      status: input.status,
      requestId: input.requestId,
      actor: externalActorForConnection(input.connection),
      run: input.connection.run,
      reason: input.reason,
    });
  };

  const handleMessage = async (c: Context) => {
    // The mount is a prefix; only the endpoint itself (with or without the trailing slash the edge
    // also accepts) is an MCP message target. A deeper path is not this endpoint.
    const pathname = new URL(c.req.url).pathname;
    if (pathname !== MCP_ENDPOINT_PATH && pathname !== `${MCP_ENDPOINT_PATH}/`) {
      return fail(c, null, MCP_ERROR_CODES.invalidRequest, "Not the MCP endpoint", 404);
    }
    if (originRefused(c)) {
      return fail(c, null, MCP_ERROR_CODES.forbidden, "Origin is not allowed", 403);
    }
    const contentType = (c.req.header("content-type") ?? "").toLowerCase();
    if (!contentType.includes("application/json")) {
      return fail(
        c,
        null,
        MCP_ERROR_CODES.invalidRequest,
        "Content-Type must be application/json",
        415,
      );
    }
    const statedVersion = c.req.header(MCP_PROTOCOL_VERSION_HEADER)?.trim();
    if (
      statedVersion &&
      !(MCP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(statedVersion)
    ) {
      return fail(
        c,
        null,
        MCP_ERROR_CODES.invalidRequest,
        `Unsupported MCP protocol version: ${statedVersion}`,
        400,
      );
    }

    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch (cause) {
      noteSwallowed("capabilities.mcp#body-parse", cause);
      return fail(c, null, MCP_ERROR_CODES.parseError, "Parse error", 400);
    }
    // Batching was removed in the 2025-06-18 revision this server pins; answering one message
    // keeps the transport unambiguous instead of silently accepting a shape the contract omits.
    if (Array.isArray(payload)) {
      return fail(c, null, MCP_ERROR_CODES.invalidRequest, "Batch requests are not supported", 400);
    }
    const parsed = mcpJsonRpcRequestSchema.safeParse(payload);
    if (!parsed.success) {
      return fail(c, null, MCP_ERROR_CODES.invalidRequest, "Invalid JSON-RPC request", 400);
    }
    const message = parsed.data;

    // A notification has no id and MUST NOT be answered with a JSON-RPC response.
    // `notifications/initialized` and `notifications/cancelled` are acknowledged at HTTP level.
    if (message.id === undefined) return c.body(null, 202);
    const id = message.id;

    if (message.method === "initialize") {
      const params = mcpInitializeParamsSchema.safeParse(message.params ?? {});
      if (!params.success) {
        return fail(c, id, MCP_ERROR_CODES.invalidParams, "Invalid initialize parameters");
      }
      return answer(
        c,
        id,
        mcpInitializeResultSchema.parse({
          protocolVersion: negotiateProtocolVersion(params.data.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: MCP_SERVER_INFO,
          instructions: INSTRUCTIONS,
        }),
      );
    }

    if (message.method === "ping") return answer(c, id, {});

    if (message.method === "tools/list") {
      const resolved = await resolveConnection(c, deps);
      // Default deny: no valid connection, unavailable authority or no current permission offers no tools.
      if (!resolved.ok) return answer(c, id, { tools: [] });
      const orgId = getOrgId(c)?.trim();
      if (!orgId) return answer(c, id, { tools: [] });
      const permissions = await currentPermissionsFor(deps, orgId, resolved.connection);
      if (!permissions) return answer(c, id, { tools: [] });
      const names = await externallyVisibleCapabilities({
        registry: deps.registry,
        connection: resolved.connection,
        orgId,
        permissions,
        isExtensionInstalled: deps.isExtensionInstalled,
      });
      return answer(c, id, { tools: capabilityTools(deps.registry, names) });
    }

    if (message.method === "tools/call") {
      const params = mcpToolCallParamsSchema.safeParse(message.params ?? {});
      if (!params.success) {
        return fail(c, id, MCP_ERROR_CODES.invalidParams, "Invalid tools/call parameters");
      }
      const capability = params.data.name.trim().toLowerCase();
      const args = params.data.arguments ?? {};

      // The organization comes from the edge-resolved request context, never from the tool arguments: a tool string
      // cannot select another tenant.
      const orgId = getOrgId(c)?.trim();
      if (!orgId) {
        return fail(c, id, MCP_ERROR_CODES.unauthorized, "Organization is required", 401);
      }

      const suppliedKey = params.data._meta?.[MCP_IDEMPOTENCY_META_KEY];
      if (suppliedKey !== undefined && typeof suppliedKey !== "string") {
        return fail(
          c,
          id,
          MCP_ERROR_CODES.invalidParams,
          `${MCP_IDEMPOTENCY_META_KEY} must be a string`,
        );
      }

      const requestId = c.get("requestId") || c.req.header("x-request-id")?.trim() || randomUUID();
      const resolved = await resolveConnection(c, deps);
      if (!resolved.ok) {
        // No identity yet: count the unaudited denial rather than appending to the tenant's evidence chain.
        recordUnauditedCapabilityDenial("mcp");
        if (resolved.unavailable) {
          return fail(
            c,
            id,
            MCP_ERROR_CODES.unavailable,
            "Capability authorization is unavailable",
            503,
          );
        }
        return fail(c, id, MCP_ERROR_CODES.unauthorized, "Authentication required", 401);
      }
      const connection = resolved.connection;

      const permissions = await currentPermissionsFor(deps, orgId, connection);
      if (!permissions) {
        await emitExternalDenial({
          orgId,
          requestId,
          connection,
          capability,
          status: 503,
          reason: "permission lookup failed",
        });
        return fail(
          c,
          id,
          MCP_ERROR_CODES.unavailable,
          "Capability authorization is unavailable",
          503,
        );
      }

      const decision = await checkExternalCapability({
        registry: deps.registry,
        connection,
        orgId,
        capability,
        permissions,
        isExtensionInstalled: deps.isExtensionInstalled,
      });
      if (!decision.allowed) {
        await emitExternalDenial({
          orgId,
          requestId,
          connection,
          capability,
          status: decision.status,
          reason: decision.reason,
        });
        return denialFailure(c, id, decision);
      }

      let lease: RuntimeLease | null = null;
      if (deps.runtime) {
        const acquired = await deps.runtime.acquire({
          orgId,
          channel: "mcp",
          scope: "mcp",
          // A capability call is bounded by the request edge; the TTL only cleans up a crashed process.
          ttlMs: 60_000,
        });
        if (!acquired.ok) {
          noteRuntimeBackoff("mcp", acquired.reason);
          const status = acquired.reason === "unavailable" ? 503 : 429;
          await emitExternalDenial({
            orgId,
            requestId,
            connection,
            capability,
            status,
            reason: `runtime_${acquired.reason}`,
          });
          if (acquired.reason === "unavailable") {
            return fail(
              c,
              id,
              MCP_ERROR_CODES.unavailable,
              "Capability runtime quota is unavailable",
              503,
            );
          }
          c.header("Retry-After", String(Math.max(1, Math.ceil(acquired.retryAfterMs / 1000))));
          return fail(
            c,
            id,
            MCP_ERROR_CODES.rateLimited,
            "Tenant runtime quota exceeded; retry later",
            429,
          );
        }
        lease = acquired.lease;
      }

      try {
        const outcome = await invokeCapabilityForRun(
          deps.registry,
          {
            orgId,
            actor: externalActorForConnection(connection),
            run: connection.run,
            name: capability,
            input: args,
            requestId,
            ...(typeof suppliedKey === "string" && suppliedKey.trim()
              ? { idempotencyKey: suppliedKey.trim() }
              : {}),
            deriveIdempotencyKey: true,
            surface: "mcp",
          },
          {
            idempotency: deps.idempotency,
            isExtensionInstalled: deps.isExtensionInstalled,
            audit: deps.audit,
            runAuthority: deps.runAuthority,
            currentPermissions: deps.currentPermissions,
          },
        );
        if (!outcome.ok) return denialFailure(c, id, outcome.denial);
        const text = JSON.stringify(outcome.result ?? null);
        return answer(c, id, mcpToolCallResultSchema.parse({ content: [{ type: "text", text }] }));
      } catch (cause) {
        // A handler failure is a tool execution error, which MCP models as a result with
        // `isError: true` so the model can correct itself. Input validation (the handler's 400)
        // is the one exception: it is a protocol error, not a tool result.
        if (cause instanceof DomainError && cause.httpStatus === 400) {
          return fail(c, id, MCP_ERROR_CODES.invalidParams, cause.message);
        }
        if (cause instanceof DomainError && cause.httpStatus === 401) {
          return fail(c, id, MCP_ERROR_CODES.unauthorized, cause.message, 401);
        }
        if (cause instanceof DomainError && cause.httpStatus === 403) {
          return fail(c, id, MCP_ERROR_CODES.forbidden, cause.message, 403);
        }
        const message = cause instanceof DomainError ? cause.message : "Capability failed";
        logLine("warn", "mcp.tool.failed", {
          capability,
          orgId,
          requestId,
          error: cause instanceof Error ? cause.message : String(cause),
        });
        return answer(
          c,
          id,
          mcpToolCallResultSchema.parse({
            content: [{ type: "text", text: message }],
            isError: true,
          }),
        );
      } finally {
        if (lease) await lease.release();
      }
    }

    return fail(c, id, MCP_ERROR_CODES.methodNotFound, `Method not found: ${message.method}`);
  };

  routes.post("/", handleMessage);
  // Hono's mount at `/api/mcp` matches "/" for the bare path; the edge is allowed to send a
  // trailing slash (`^/api/mcp/?$`), which only the wildcard route sees. `handleMessage` rejects a
  // deeper path, so the wildcard is a trailing-slash accommodation, not an open prefix.
  routes.post("*", handleMessage);

  // The streamable HTTP transport requires POST for messages; this endpoint offers no SSE stream
  // and no session to terminate, so everything else is 405 with the allowed method stated.
  routes.all("*", (c) => {
    c.header("Allow", "POST");
    return c.body(null, 405);
  });

  return routes;
}
