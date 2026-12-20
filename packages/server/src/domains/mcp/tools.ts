import { type McpTool, type McpToolInputSchema, mcpToolSchema } from "@noname/contracts/mcp";
import type { CapabilityRegistry } from "../capabilities";

/**
 * The MCP tool list, derived from the capability registry (F3).
 *
 * There is no tool catalogue in this file. `registry.names()` is the list, `registry.definition()`
 * supplies the description and the input schema, and the capability's *name* is the tool name —
 * so a capability that is renamed, added or removed changes the agent-facing surface in the same
 * commit with no second edit. Capabilities that have not declared a `tool` descriptor are still
 * listed with the generic object schema below: an MCP client then learns that the tool exists and
 * accepts an object, while the capability's own Zod parser still rejects a bad argument.
 */
export const GENERIC_TOOL_INPUT_SCHEMA: McpToolInputSchema = {
  type: "object",
  additionalProperties: true,
};

export function capabilityTools(
  registry: CapabilityRegistry,
  names: readonly string[] = registry.names(),
): McpTool[] {
  const tools: McpTool[] = [];
  for (const name of names) {
    const definition = registry.definition(name);
    // `names()` and `definition()` read the same map: a missing definition is unreachable, and
    // skipping (rather than asserting) keeps the loop total if the registry ever changes that.
    if (!definition) continue;
    tools.push(
      mcpToolSchema.parse({
        name,
        description:
          definition.tool?.description ?? `Capability ${name} (${definition.kind} capability).`,
        inputSchema: definition.tool?.inputSchema ?? GENERIC_TOOL_INPUT_SCHEMA,
      }),
    );
  }
  return tools;
}
