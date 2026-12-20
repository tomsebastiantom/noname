/**
 * Input keys only internal callers may write: they steer policy, the tool allowlist, the run-tree
 * identity, trace propagation or the delegator grant. Client/workflow input must not set them.
 */
export const RESERVED_AGENT_INPUT_KEYS = new Set([
  "actorGrant",
  "actionCeiling",
  "agentLabel",
  "agentSlug",
  "agentType",
  "allowedTools",
  "maxSteps",
  "onBehalfOf",
  "registeredAgentId",
  "taskId",
  "__workflow",
  "__workflowTrace",
]);

export function withoutReservedAgentInput(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).filter(([key]) => !RESERVED_AGENT_INPUT_KEYS.has(key)),
  );
}
