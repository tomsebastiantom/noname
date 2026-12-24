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
  // LLM run choice (RFC §6.4): a client sends `{model, credentialId}` at the top level; the agent
  // service writes the resolved/pinned choice into the stored input itself.
  "model",
  "credentialId",
  // Pinned funding/ceiling context: written by the run service/worker, never by client or workflow input.
  "funding",
  "runTokensLimit",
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
