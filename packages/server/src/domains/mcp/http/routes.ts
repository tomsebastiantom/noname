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
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import { DomainError } from "../../../kernel/errors/domain-error";
import { logLine } from "../../../platform/logger";
import { getOrgId } from "../../../platform/org";
import { noteSwallowed } from "../../../platform/swallowed";
import {
  type CapabilityCallAudit,
  type CapabilityIdempotencyStore,
  type CapabilityRegistry,
  invokeCapability,
  type OrgMembership,
} from "../../capabilities";
import { capabilityTools } from "../tools";

/**
 * The MCP endpoint: streamable HTTP, JSON responses (F3).
 *
 * Why this shape:
 * - **One tool catalogue.** `tools/list` is `capabilityTools(registry)`; nothing here names a
 *   capability.
 * - **One authorization path.** `tools/call` calls `invokeCapability`, the same function the HTTP
 *   route calls. Identity, org membership, permission, resource authorization, idempotency and the
 *   audit outcome are that function's decisions; this transport renders its typed denial as a
 *   JSON-RPC error with the status the decision chose, so a denied call is never a 200 with an error
 *   buried in `content`.
 * - **Stateless.** No `Mcp-Session-Id` is issued: a session needs shared storage for a
 *   multi-replica API and the transport allows a stateless server. A command's key is the caller's
 *   `_meta` value or one the shared invocation derives from the actor and the content — never for an
 *   anonymous caller, whose identical requests are different callers.
 * - **No SDK dependency.** `@modelcontextprotocol/sdk` is a transitive dependency of
 *   `@mastra/core`; this package does not declare it and a lane cannot edit the lockfile. The four
 *   methods a capability server needs are implemented against the pinned wire contract in
 *   `@noname/contracts/mcp`.
 */
export type McpRouteDeps = {
  registry: CapabilityRegistry;
  tenantSettings?: Pick<TenantSettingsService, "get">;
  idempotency?: CapabilityIdempotencyStore;
  isExtensionInstalled?: (orgId: string, extension: string) => Promise<boolean>;
  audit?: CapabilityCallAudit;
  /** Overrides the org-membership check; tests inject a stub so no IdP is needed. */
  membership?: OrgMembership;
};

const INSTRUCTIONS =
  "Tools are this organization's capabilities. Call tools/list for the current catalogue, then " +
  "tools/call with the capability name and its arguments. Commands accept " +
  `\`_meta["${MCP_IDEMPOTENCY_META_KEY}"]\`; an identical retried call otherwise replays.`;

type JsonStatus = 200 | 400 | 401 | 403 | 404 | 405 | 409 | 415 | 503;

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
 * The origin this request was served under, as a full `scheme://host[:port]`.
 *
 * An edge request reaches the origin with the public identity in `x-forwarded-host` /
 * `x-forwarded-proto`; a direct call falls back to the request URL. Forwarded headers are only
 * trusted because `orgMiddleware` runs first and rejects a production request that did not arrive
 * through the edge, so a caller cannot choose the origin a check compares against.
 */
function requestOrigin(c: Context): string | null {
  const url = new URL(c.req.url);
  const forwardedHost = c.req.header("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase();
  const forwardedProto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const host =
    forwardedHost || c.req.header("host")?.trim().toLowerCase() || url.host.toLowerCase();
  if (!host) return null;
  const proto = forwardedProto || url.protocol.replace(":", "").toLowerCase();
  return `${proto}://${host}`;
}

/**
 * An `Origin`, when present, must equal the origin the request was served under — scheme, host and
 * port. Browsers always send it; the MCP transport requires origin validation so a malicious page
 * cannot drive a local endpoint (DNS rebinding). A missing `Origin` is allowed: non-browser MCP
 * clients do not send one, and there is no browser context to bind.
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
      return answer(c, id, { tools: capabilityTools(deps.registry) });
    }

    if (message.method === "tools/call") {
      const params = mcpToolCallParamsSchema.safeParse(message.params ?? {});
      if (!params.success) {
        return fail(c, id, MCP_ERROR_CODES.invalidParams, "Invalid tools/call parameters");
      }
      const capability = params.data.name.trim().toLowerCase();
      const args = params.data.arguments ?? {};

      // The organization comes from the edge-resolved request context, never from the tool
      // arguments: a tool string cannot select another tenant.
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
      try {
        const outcome = await invokeCapability(
          c,
          deps.registry,
          {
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
            tenantSettings: deps.tenantSettings,
            idempotency: deps.idempotency,
            isExtensionInstalled: deps.isExtensionInstalled,
            audit: deps.audit,
            membership: deps.membership,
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
