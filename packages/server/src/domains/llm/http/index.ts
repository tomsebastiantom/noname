/**
 * LLM HTTP surface: org routes (`/api/integrations/:orgId/llm/...`, `:orgId` = store slug) and
 * platform routes (`/api/platform/llm`). Mounted by `routes/llm.ts`; the domain barrel stays free
 * of Hono.
 */
export { type LlmAuditEvent, type LlmAuditSink, writeLlmAudit } from "./audit";
export { readOptionalJson } from "./body";
export {
  ORG_LLM_PERMISSIONS,
  type OrgLlmActor,
  requireLlmOperator,
  requireOrgHuman,
  requireOrgLlmActor,
} from "./guards";
export { createLlmPlatformRoutes, type LlmPlatformRouteDeps } from "./platform-routes";
export { createLlmOrgRoutes, type LlmOrgRouteDeps } from "./routes";
export {
  PLATFORM_USAGE_BUCKET_KEY,
  projectOrgUsagePage,
} from "./usage-projection";
