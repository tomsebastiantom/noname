import { describe, expect, it } from "vitest";
import { capabilityEntries, createCapabilityRegistry } from "../capabilities";
import { capabilityTools, GENERIC_TOOL_INPUT_SCHEMA } from "./tools";

describe("MCP tools derived from the capability registry", () => {
  it("uses the registry as the catalogue and the capability name as the tool name", () => {
    const registry = createCapabilityRegistry(
      capabilityEntries({
        "commerce.orders.get": {
          kind: "query",
          handler: async () => ({}),
          tool: {
            description: "Read one order.",
            inputSchema: {
              type: "object",
              properties: { orderId: { type: "string", format: "uuid" } },
              required: ["orderId"],
            },
          },
        },
        "forms.render": { kind: "query", handler: async () => ({}) },
      }),
    );

    const tools = capabilityTools(registry);
    expect(tools.map((tool) => tool.name)).toEqual(["commerce.orders.get", "forms.render"]);
    expect(tools[0]?.description).toBe("Read one order.");
    expect(tools[0]?.inputSchema).toMatchObject({
      type: "object",
      required: ["orderId"],
    });
  });

  it("still lists a capability that declares no descriptor, with the generic object schema", () => {
    const registry = createCapabilityRegistry(
      capabilityEntries({ "forms.render": { kind: "query", handler: async () => ({}) } }),
    );
    const [tool] = capabilityTools(registry);
    expect(tool).toEqual({
      name: "forms.render",
      description: "Capability forms.render (query capability).",
      inputSchema: GENERIC_TOOL_INPUT_SCHEMA,
    });
  });

  it("follows the registry when a capability is added or removed", () => {
    const registry = createCapabilityRegistry();
    expect(capabilityTools(registry)).toEqual([]);
    registry.register("alpha.beta", {
      kind: "command",
      permission: "storefront:view",
      handler: async () => ({}),
      tool: { inputSchema: { type: "object", properties: { id: { type: "string" } } } },
    });
    expect(capabilityTools(registry).map((tool) => tool.name)).toEqual(["alpha.beta"]);
  });
});
