import type { Hono } from "hono";
import type { EvidenceService } from "../domains/evidence/ports";
import type { LlmDomain } from "../domains/llm";
import {
  createLlmPlatformRoutes,
  createLlmTenantRoutes,
  type LlmAuditSink,
} from "../domains/llm/http";
import type { TenantSettingsService } from "../kernel/documents/ports";

/**
 * Mounts the LLM HTTP surfaces (RFC-LLM §11): the tenant router on the existing
 * `/api/integrations` prefix (`/:orgId/llm/...`) and the platform router on `/api/platform/llm`.
 *
 * Extracted from `bootstrap.ts` (SRV-C-01 / `bootstrap-size.test.ts`) like every other `routes/`
 * mount module. The audit sink is the evidence domain's writer, injected here so the `llm` domain
 * itself stays a leaf (it never imports `evidence`); the tenant router resolves store slugs with
 * the same `TenantSettingsService` the old integrations surface used.
 */
export function mountLlmRoutes(
  app: Hono,
  llm: Pick<LlmDomain, "service">,
  evidence: Pick<EvidenceService, "audit">,
  tenantSettings?: TenantSettingsService,
): void {
  const audit: LlmAuditSink = async (event) => {
    await evidence.audit(event);
  };
  app.route(
    "/api/integrations",
    createLlmTenantRoutes({
      service: llm.service,
      audit,
      ...(tenantSettings ? { tenantSettings } : {}),
    }),
  );
  app.route("/api/platform/llm", createLlmPlatformRoutes({ service: llm.service, audit }));
}
