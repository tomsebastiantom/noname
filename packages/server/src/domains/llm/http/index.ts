/**
 * LLM HTTP surface: tenant routes (`/api/integrations/:orgId/llm/...`) and platform routes
 * (`/api/platform/llm`). Mounted by `routes/llm.ts`; the domain barrel stays free of Hono.
 */
export { type LlmAuditEvent, type LlmAuditSink, writeLlmAudit } from "./audit";
export { readOptionalJson } from "./body";
export {
  requireLlmOperator,
  requireTenantHuman,
  requireTenantLlmActor,
  TENANT_LLM_PERMISSIONS,
  type TenantLlmActor,
} from "./guards";
export { createLlmPlatformRoutes, type LlmPlatformRouteDeps } from "./platform-routes";
export { createLlmTenantRoutes, type LlmTenantRouteDeps } from "./routes";
