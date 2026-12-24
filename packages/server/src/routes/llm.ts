import type { Hono } from "hono";
import type { EvidenceService } from "../domains/evidence/ports";
import type { LlmDomain } from "../domains/llm";
import {
  createLlmOrgRoutes,
  createLlmPlatformRoutes,
  type LlmAuditSink,
} from "../domains/llm/http";
import type { StoreSlugResolver } from "../platform/site-id";

/**
 * The minimal tenant-directory read the platform LLM routes need to validate an org id.
 * `TenantDirectoryStore` (the PostgreSQL directory) satisfies it structurally; a small port here
 * keeps `domains/llm/http` independent of the tenant-registry domain.
 */
export type LlmOrgDirectory = {
  get(orgId: string): Promise<{ status: string; isPlatform: boolean } | null>;
};

/**
 * Mounts the LLM HTTP surfaces (RFC-LLM §11): the org router on the existing `/api/integrations`
 * prefix (`/:orgId/llm/...`, `:orgId` = org store slug) and the platform router on
 * `/api/platform/llm`.
 *
 * Extracted from `bootstrap.ts` (SRV-C-01 / `bootstrap-size.test.ts`) like every other `routes/`
 * mount module. The audit sink is the evidence domain's writer, injected here so the `llm` domain
 * itself stays a leaf (it never imports `evidence`). Org routes resolve slugs through the tenant
 * settings service (the same resolver the old integrations surface used); platform per-org routes
 * validate org ids against the tenant directory (unknown/deleted/platform orgs → 404, no write, no
 * audit row).
 */
export function mountLlmRoutes(
  app: Hono,
  llm: Pick<LlmDomain, "service">,
  evidence: Pick<EvidenceService, "audit">,
  orgDirectory: LlmOrgDirectory,
  orgResolver?: StoreSlugResolver,
): void {
  const audit: LlmAuditSink = async (event) => {
    await evidence.audit(event);
  };
  const orgExists = async (orgId: string): Promise<boolean> => {
    const entry = await orgDirectory.get(orgId);
    return entry !== null && entry.status !== "deleted" && !entry.isPlatform;
  };
  app.route(
    "/api/integrations",
    createLlmOrgRoutes({
      service: llm.service,
      audit,
      ...(orgResolver ? { orgResolver } : {}),
    }),
  );
  app.route(
    "/api/platform/llm",
    createLlmPlatformRoutes({ service: llm.service, audit, orgExists }),
  );
}
