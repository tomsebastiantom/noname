import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  MCP_ENDPOINT_PATH,
  MCP_ERROR_CODES,
  MCP_IDEMPOTENCY_META_KEY,
  mcpInitializeParamsSchema,
  mcpInitializeResultSchema,
  mcpJsonRpcErrorResponseSchema,
  mcpJsonRpcRequestSchema,
  mcpJsonRpcResponseSchema,
  mcpToolCallParamsSchema,
  mcpToolCallResultSchema,
  mcpToolDescriptorSchema,
  mcpToolSchema,
  mcpToolsListResultSchema,
  negotiateProtocolVersion,
  toMcpInputSchema,
} from "./mcp";

describe("MCP wire contract", () => {
  it("accepts the initialize request/result the streamable HTTP transport sends", () => {
    const params = mcpInitializeParamsSchema.parse({
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "walk", version: "1.0.0" },
    });
    expect(params.protocolVersion).toBe("2025-06-18");
    expect(
      mcpInitializeResultSchema.parse({
        protocolVersion: "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "noname", version: "1.0.0" },
      }).serverInfo.name,
    ).toBe("noname");
  });

  it("distinguishes a request from a notification by the id", () => {
    expect(
      mcpJsonRpcRequestSchema.parse({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/list",
        params: {},
      }).id,
    ).toBe(7);
    expect(
      mcpJsonRpcRequestSchema.parse({ jsonrpc: "2.0", method: "notifications/initialized" }).id,
    ).toBeUndefined();
  });

  it("rejects a message that is not JSON-RPC 2.0", () => {
    expect(
      mcpJsonRpcRequestSchema.safeParse({ jsonrpc: "1.0", id: 1, method: "ping" }).success,
    ).toBe(false);
  });

  it("pins the error envelope and the authorization codes", () => {
    expect(
      mcpJsonRpcErrorResponseSchema.parse({
        jsonrpc: "2.0",
        id: 1,
        error: { code: MCP_ERROR_CODES.forbidden, message: "Forbidden" },
      }).error.code,
    ).toBe(-32002);
    expect(MCP_ERROR_CODES.unauthorized).toBe(-32001);
  });

  it("only admits a union that is either a result or an error", () => {
    expect(mcpJsonRpcResponseSchema.safeParse({ jsonrpc: "2.0", id: 1, result: {} }).success).toBe(
      true,
    );
    expect(mcpJsonRpcResponseSchema.safeParse({ jsonrpc: "2.0", id: 1 }).success).toBe(false);
  });

  it("requires type: object at the root of a tool input schema", () => {
    expect(
      mcpToolSchema.parse({
        name: "commerce.orders.get",
        inputSchema: { type: "object", properties: { orderId: { type: "string" } } },
      }).name,
    ).toBe("commerce.orders.get");
    expect(mcpToolSchema.safeParse({ name: "x", inputSchema: { type: "array" } }).success).toBe(
      false,
    );
  });

  it("keeps the capability-declared descriptor nameless so the registry key is the one name", () => {
    const descriptor = mcpToolDescriptorSchema.parse({
      description: "Read one order.",
      inputSchema: { type: "object" },
    });
    expect("name" in descriptor).toBe(false);
  });

  it("parses the tools/list and tools/call results a client consumes", () => {
    expect(
      mcpToolsListResultSchema.parse({
        tools: [
          {
            name: "commerce.orders.search",
            description: "Search orders.",
            inputSchema: { type: "object", properties: {}, required: [] },
          },
        ],
      }).tools,
    ).toHaveLength(1);
    const call = mcpToolCallResultSchema.parse({
      content: [{ type: "text", text: "{}" }],
      isError: false,
    });
    expect(call.content[0]?.type).toBe("text");
    expect(
      mcpToolCallParamsSchema.parse({
        name: "commerce.orders.search",
        arguments: { limit: 5 },
        _meta: { [MCP_IDEMPOTENCY_META_KEY]: "key-1" },
      })._meta?.[MCP_IDEMPOTENCY_META_KEY],
    ).toBe("key-1");
  });

  it("generates the input schema from the same Zod object the handler parses", () => {
    const input = z.object({
      orderId: z.string().uuid(),
      reason: z.string().trim().min(3).max(500),
      note: z.string().optional(),
    });
    const schema = toMcpInputSchema(input);
    expect(schema).toMatchObject({
      type: "object",
      required: ["orderId", "reason"],
      properties: {
        orderId: { type: "string", format: "uuid" },
        reason: { type: "string", minLength: 3, maxLength: 500 },
      },
    });
    // The dialect URI is not repeated inside the fragment MCP calls `inputSchema`.
    expect("$schema" in schema).toBe(false);
  });

  it("negotiates a supported revision and falls back to the pinned one", () => {
    expect(negotiateProtocolVersion("2025-03-26")).toBe("2025-03-26");
    expect(negotiateProtocolVersion("2024-11-05")).toBe("2025-06-18");
    expect(MCP_ENDPOINT_PATH).toBe("/api/mcp");
  });
});
