/**
 * Public native-agent surface. The model gateway and single-step AI SDK transport moved to
 * `domains/llm/runtime` in the LLM RFC; re-exported here so the eval harness keeps one import site
 * for the native loop's model seam.
 */

export type {
  ModelGateway,
  ModelOutput,
  ModelProviderKind,
  ModelReference,
  TokenUsage,
} from "../../llm/runtime";
export { createAiSdkTransport, createModelGateway } from "../../llm/runtime";
