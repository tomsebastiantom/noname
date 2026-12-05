import { z } from "zod";

/**
 * Model Context Protocol wire contract (F3).
 *
 * The MCP endpoint is a JSON-RPC 2.0 surface carried by the **streamable HTTP** transport
 * (MCP revision 2025-06-18). These are the shapes that cross the wire and nothing else: the
 * tool list is not described here, because it is derived from the capability registry at
 * request time (`packages/server/src/domains/mcp`). A tool name that appears in this file
 * would be a second catalogue.
 *
 * Why a hand-written subset instead of `@modelcontextprotocol/sdk`: the SDK is a transitive
 * dependency of `@mastra/core`, not one this package declares, and a lane may not edit the
 * lockfile/root install. The surface this endpoint needs (`initialize`, `tools/list`,
 * `tools/call`, `ping`, notifications) is small and is pinned here so the transport cannot
 * drift silently; when the SDK is promoted to a direct dependency the schemas still describe
 * the same bytes.
 */

/**
 * The revision this server implements and negotiates to when the client asks for an unknown one.
 *
 * Exactly one revision is advertised. The endpoint implements 2025-06-18 (streamable HTTP, no
 * batching); claiming 2025-11-25 would promise task/UI extensions it does not implement, and
 * claiming 2025-03-26 would promise batching it rejects. A client asking for either is answered
 * with 2025-06-18, which is the spec's "another version it supports" branch.
 */
export const MCP_PROTOCOL_VERSION = "2025-06-18" as const;

/** Revisions this server can speak — one, so `initialize` cannot over-claim a delta it omits. */
export const MCP_SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18"] as const;

export type McpProtocolVersion = (typeof MCP_SUPPORTED_PROTOCOL_VERSIONS)[number];

/** Header the client uses to state the negotiated revision on every request after `initialize`. */
export const MCP_PROTOCOL_VERSION_HEADER = "mcp-protocol-version";

/** The single endpoint the streamable HTTP transport is mounted on. */
export const MCP_ENDPOINT_PATH = "/api/mcp";

/** The server identity announced in `initialize`. Informational; clients must not gate on it. */
export const MCP_SERVER_INFO = { name: "noname", version: "1.0.0" } as const;

/**
 * `_meta` key a caller may use to supply an idempotency key for a command capability.
 *
 * Same meaning as the HTTP `Idempotency-Key` header. When it is absent the endpoint derives a
 * stable key from the request content, so an identical retry replays and can never execute a
 * command twice (see `domains/mcp/http/routes.ts`).
 */
export const MCP_IDEMPOTENCY_META_KEY = "noname/idempotency-key";

export const mcpJsonRpcIdSchema = z.union([z.string(), z.number().int()]);
export type McpJsonRpcId = z.infer<typeof mcpJsonRpcIdSchema>;

/**
 * One JSON-RPC message. A request has an `id`; a notification does not. `params` stays an open
 * record because the transport must be able to reject an unknown method rather than fail schema
 * validation before it can name one.
 */
export const mcpJsonRpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: mcpJsonRpcIdSchema.optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type McpJsonRpcRequest = z.infer<typeof mcpJsonRpcRequestSchema>;

export const mcpJsonRpcErrorSchema = z.object({
  code: z.number().int(),
  message: z.string(),
  data: z.unknown().optional(),
});
export type McpJsonRpcError = z.infer<typeof mcpJsonRpcErrorSchema>;

export const mcpJsonRpcResultSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([mcpJsonRpcIdSchema, z.null()]),
  result: z.unknown(),
});
export type McpJsonRpcResult = z.infer<typeof mcpJsonRpcResultSchema>;

export const mcpJsonRpcErrorResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([mcpJsonRpcIdSchema, z.null()]),
  error: mcpJsonRpcErrorSchema,
});
export type McpJsonRpcErrorResponse = z.infer<typeof mcpJsonRpcErrorResponseSchema>;

export const mcpJsonRpcResponseSchema = z.union([
  mcpJsonRpcResultSchema,
  mcpJsonRpcErrorResponseSchema,
]);
export type McpJsonRpcResponse = z.infer<typeof mcpJsonRpcResponseSchema>;

/**
 * JSON-RPC error codes this endpoint can answer with.
 *
 * The first five are the JSON-RPC 2.0 set. The rest are in the implementation-defined server-error
 * range (-32000…-32099) because MCP does not standardise authorization or conflict failures:
 * unauthenticated is `-32001`, authenticated-but-forbidden is `-32002`, an idempotency conflict is
 * `-32009` and an unavailable capability is `-32003`. Each denial also answers with the matching
 * HTTP status (401/403/409/503), which is what makes a denied call "not a 200" at both layers.
 */
export const MCP_ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  unauthorized: -32001,
  forbidden: -32002,
  unavailable: -32003,
  conflict: -32009,
} as const;

export const mcpInitializeParamsSchema = z.object({
  protocolVersion: z.string().min(1),
  capabilities: z.record(z.string(), z.unknown()).optional(),
  clientInfo: z.object({ name: z.string().min(1), version: z.string().min(1) }).optional(),
});
export type McpInitializeParams = z.infer<typeof mcpInitializeParamsSchema>;

export const mcpServerCapabilitiesSchema = z.object({
  tools: z.object({ listChanged: z.boolean().optional() }).optional(),
});
export type McpServerCapabilities = z.infer<typeof mcpServerCapabilitiesSchema>;

export const mcpInitializeResultSchema = z.object({
  protocolVersion: z.string().min(1),
  capabilities: mcpServerCapabilitiesSchema,
  serverInfo: z.object({ name: z.string().min(1), version: z.string().min(1) }),
  instructions: z.string().optional(),
});
export type McpInitializeResult = z.infer<typeof mcpInitializeResultSchema>;

/**
 * JSON Schema 2020-12 for a tool's arguments. MCP requires `type: "object"` at the root; every
 * other keyword is preserved, including `additionalProperties`, `default` and `format`.
 */
export const mcpToolInputSchemaSchema = z
  .object({ type: z.literal("object") })
  .catchall(z.unknown());
export type McpToolInputSchema = z.infer<typeof mcpToolInputSchemaSchema>;

/**
 * The tool metadata a **capability** declares. It deliberately has no `name`: the registry key
 * is the tool name, so a capability cannot publish a tool under a name other than its own.
 */
export const mcpToolDescriptorSchema = z.object({
  description: z.string().min(1).optional(),
  inputSchema: mcpToolInputSchemaSchema,
});
export type McpToolDescriptor = z.infer<typeof mcpToolDescriptorSchema>;

export const mcpToolSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1).optional(),
  inputSchema: mcpToolInputSchemaSchema,
});
export type McpTool = z.infer<typeof mcpToolSchema>;

export const mcpToolsListResultSchema = z.object({
  tools: z.array(mcpToolSchema),
  nextCursor: z.string().optional(),
});
export type McpToolsListResult = z.infer<typeof mcpToolsListResultSchema>;

export const mcpToolCallParamsSchema = z.object({
  name: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()).optional(),
  _meta: z.record(z.string(), z.unknown()).optional(),
});
export type McpToolCallParams = z.infer<typeof mcpToolCallParamsSchema>;

export const mcpTextContentSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
});
export type McpTextContent = z.infer<typeof mcpTextContentSchema>;

export const mcpToolCallResultSchema = z.object({
  content: z.array(mcpTextContentSchema),
  isError: z.boolean().optional(),
});
export type McpToolCallResult = z.infer<typeof mcpToolCallResultSchema>;

/**
 * Echo the client's revision when this server speaks it; otherwise answer with the pinned one.
 *
 * The schema-generation rule for a tool descriptor lives with the capability contract
 * (`capabilityToolDescriptor` in `@noname/verticals`), not here: a capability is not an MCP
 * construct, and this module must not become the place a vertical reaches into a transport to
 * build one. What this contract owns is the structural check on the wire shape
 * (`mcpToolDescriptorSchema`), applied at the registry edge and again when a tool is listed.
 */
export function negotiateProtocolVersion(requested: string): McpProtocolVersion {
  return (MCP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? (requested as McpProtocolVersion)
    : MCP_PROTOCOL_VERSION;
}
