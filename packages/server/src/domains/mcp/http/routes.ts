import { randomUUID } from "node:crypto";
import {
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
import { getOrgId, getUserId } from "../../../platform/org";
import { verifiedUserId } from "../../auth/http/middleware";
import {
  type CapabilityCallAudit,
  type CapabilityIdempotencyStore,
  type CapabilityRegistry,
  hashCapabilityRequest,
  invokeCapability,
} from "../../capabilities";
import { capabilityTools } from "../tools";

/**
 * The MCP endpoint: streamable HTTP, JSON responses (F3).
 *
 * Why this shape:
 * - **One tool catalogue.** `tools/list` is `capabilityTools(registry)`; nothing here names a
 *   capability.
 * - **One authorization path.** `tools/call` calls `invokeCapability`, the same function the HTTP
 *   route calls. A denial is a `Response` from that function; this transport turns it into a
 *   JSON-RPC error with the same HTTP status (401/403), so a denied call is never a 200 with an
 *   error buried in `content`.
 * - **Stateless.** No `Mcp-Session-Id` is issued: a session needs shared storage for a
 *   multi-replica API and the transport allows a stateless server. What a session would have
 *   carried — the idempotency identity — is derived from the request content instead (see
 *   `idempotencyKey` below), which is replica-safe and replay-safe.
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
};

const INSTRUCTIONS =
  "Tools are this organization's capabilities. Call tools/list for the current catalogue, then " +
  "tools/call with the capability name and its arguments. Commands accept " +
  `\`_meta["${MCP_IDEMPOTENCY_META_KEY}"]\`; an identical retried call otherwise replays.`;

type JsonStatus = 200 | 400 | 401 | 403 | 405 | 415;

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
 * An `Origin`, when present, must match the host the request was served from. Browsers always
 * send it for a cross-origin call, and the MCP transport requires origin validation so a malicious
 * page cannot drive a local endpoint (DNS rebinding). A missing `Origin` is allowed: non-browser
 * MCP clients do not send one.
 */
function originRefused(origin: string | undefined, hostHeader: string | undefined): boolean {
  const trimmed = origin?.trim();
  if (!trimmed) return false;
  const host = (hostHeader ?? "").split(",")[0]?.trim().toLowerCase();
  if (!host) return false;
  try {
    return new URL(trimmed).hostname.toLowerCase() !== host.replace(/:\d+$/, "");
  } catch {
    return true;
  }
}

async function denialMessage(denial: Response): Promise<string> {
  try {
    const body = (await denial.clone().json()) as { error?: unknown };
    return typeof body.error === "string" && body.error.trim() ? body.error : "Capability denied";
  } catch {
    return "Capability denied";
  }
}

/**
 * The idempotency key for one tool call.
 *
 * A command needs one, exactly as the HTTP route needs `Idempotency-Key`. `_meta` lets a client
 * choose it; otherwise it is derived from organization + actor + capability + arguments, so a
 * transport retry of the same call replays instead of executing twice, two different callers never
 * share a replay, and two *different* calls never collide across replicas.
 */
function idempotencyKeyFor(
  orgId: string,
  actorId: string | undefined,
  capability: string,
  args: unknown,
): string {
  return `mcp:${hashCapabilityRequest({
    orgId,
    actorId: actorId ?? null,
    capability,
    arguments: args,
  })}`;
}

export function createMcpRoutes(deps: McpRouteDeps): Hono {
  const routes = new Hono();

  routes.post("/", async (c) => {
    if (
      originRefused(
        c.req.header("origin"),
        c.req.header("x-forwarded-host") ?? c.req.header("host"),
      )
    ) {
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
    } catch {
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
      // The edge forwards the caller's bearer token (or the browser session) on this route; the
      // signed edge headers are the fallback for a direct/dev call. Either way the same user id
      // reaches `invokeCapability` that the HTTP capability route would use.
      const edgeActorId = getUserId(c)?.trim();
      const actorId = (await verifiedUserId(c)) ?? (edgeActorId || undefined);
      // `invokeCapability` reads the actor from the Hono context exactly as the HTTP route does;
      // writing the verified subject here makes both transports hand the capability the same id.
      if (actorId) c.set("userId", actorId);

      const suppliedKey = params.data._meta?.[MCP_IDEMPOTENCY_META_KEY];
      if (suppliedKey !== undefined && typeof suppliedKey !== "string") {
        return fail(
          c,
          id,
          MCP_ERROR_CODES.invalidParams,
          `${MCP_IDEMPOTENCY_META_KEY} must be a string`,
        );
      }
      const idempotencyKey =
        (typeof suppliedKey === "string" && suppliedKey.trim()) ||
        idempotencyKeyFor(orgId, actorId, capability, args);
      if (idempotencyKey.length > 200) {
        return fail(c, id, MCP_ERROR_CODES.invalidParams, "Idempotency key is too long");
      }

      const requestId = c.get("requestId") || c.req.header("x-request-id")?.trim() || randomUUID();
      try {
        const outcome = await invokeCapability(
          c,
          deps.registry,
          { name: capability, input: args, requestId, idempotencyKey, surface: "mcp" },
          {
            tenantSettings: deps.tenantSettings,
            idempotency: deps.idempotency,
            isExtensionInstalled: deps.isExtensionInstalled,
            audit: deps.audit,
          },
        );
        if (!outcome.ok) {
          const status = outcome.denial.status;
          const message = await denialMessage(outcome.denial);
          if (status === 401) return fail(c, id, MCP_ERROR_CODES.unauthorized, message, 401);
          if (status === 403) return fail(c, id, MCP_ERROR_CODES.forbidden, message, 403);
          if (status === 400 || status === 404 || status === 409) {
            return fail(c, id, MCP_ERROR_CODES.invalidParams, message);
          }
          return fail(c, id, MCP_ERROR_CODES.internalError, message);
        }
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
  });

  // The streamable HTTP transport requires POST for messages; this endpoint offers no SSE stream
  // and no session to terminate, so everything else is 405 with the allowed method stated.
  routes.all("*", (c) => {
    c.header("Allow", "POST");
    return c.body(null, 405);
  });

  return routes;
}
