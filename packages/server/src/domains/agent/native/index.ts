/**
 * Public native-agent surface for other domains (the eval harness imports the C1 gateway and
 * single-step AI SDK transport here rather than reaching into the internal `adapters/` folder).
 */
export { createAiSdkTransport } from "./adapters/ai-sdk";
export { createModelGateway, parseModelSpec } from "./gateway";
export type {
  ModelGateway,
  ModelProviderName,
  ModelResponse,
  TokenUsage,
} from "./types";
