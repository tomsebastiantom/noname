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
  get(orgId: string): Promise<{
    status: string;
    provisioningState: string;
    excludedReason: string | null;
    isPlatform: boolean;
  } | null>;
};

/**
 * Whether a directory row is a **selectable** LLM target: the directory's own selectability rule
 * (`domains/tenant-registry/service.ts`) — known, `status:"active"`, `provisioningState:"ready"`,
 * not excluded, not the platform org. Unknown, deleted, suspended, offboarding, not-ready, excluded
 * and platform-org ids are all refused (404, no write, no audit row).
 */
export function isSelectableLlmOrg(
  entry: {
    status: string;
    provisioningState: string;
    excludedReason: string | null;
    isPlatform: boolean;
  } | null,
): boolean {
  return (
    entry !== null &&
    entry.status === "active" &&
    entry.provisioningState === "ready" &&
    entry.excludedReason === null &&
    !entry.isPlatform
  );
}

/**
 * Mounts the LLM HTTP surfaces (RFC-LLM §11): the org router on the existing `/api/integrations`
 * prefix (`/:orgId/llm/...`, `:orgId` = org store slug) and the platform router on
 * `/api/platform/llm`.
 *
 * Extracted from `bootstrap.ts` (SRV-C-01 / `bootstrap-size.test.ts`) like every other `routes/`
 * mount module. Both seams are **required** so a wiring that forgets one fails to compile rather
 * than silently falling back to raw org ids or accepting any org id:
 * - `orgResolver`: store slug → org id (the tenant settings service; `platform` → platform org);
 * - `orgDirectory`: tenant directory used to validate platform per-org ids (selectability rule).
 *
 * The audit sink is the evidence domain's writer, injected here so the `llm` domain itself stays a
 * leaf (it never imports `evidence`).
 */
export function mountLlmRoutes(
  app: Hono,
  llm: Pick<LlmDomain, "service">,
  evidence: Pick<EvidenceService, "audit">,
  orgDirectory: LlmOrgDirectory,
  orgResolver: StoreSlugResolver,
): void {
  const audit: LlmAuditSink = async (event) => {
    await evidence.audit(event);
  };
  const orgExists = async (orgId: string): Promise<boolean> =>
    isSelectableLlmOrg(await orgDirectory.get(orgId));
  app.route(
    "/api/integrations",
    createLlmOrgRoutes({
      service: llm.service,
      audit,
      orgResolver,
    }),
  );
  app.route(
    "/api/platform/llm",
    createLlmPlatformRoutes({ service: llm.service, audit, orgExists }),
  );
}
