import { createTenantDirectoryRoutes } from "./http/api";
import type { TenantDirectoryService, TenantDirectoryStore } from "./ports";
import { createTenantDirectoryService } from "./service";

export type { TenantDirectoryEntry, TenantDirectoryService, TenantSelectability } from "./ports";
export { TENANT_STATUSES, type TenantStatus } from "./schema";

export function createTenantDirectoryDomain(deps: {
  /** Built by the composition root (`bootstrap.ts`). */
  store: TenantDirectoryStore;
  verdict?: (input: {
    orgId: string;
    checksVersion?: string | null;
  }) => Promise<{ status: "pass" | "block" | "unverified" | "missing"; reason?: string }>;
  rollback?: (input: { orgId: string; actorId: string }) => Promise<unknown>;
  softDelete?: (input: { orgId: string; actorId: string }) => Promise<{ status: string }>;
  purge?: (input: {
    orgId: string;
    actorId: string;
  }) => Promise<{ purged: boolean; state: unknown }>;
  purgeStatus?: (input: { orgId: string }) => Promise<unknown>;
  history?: (input: { orgId: string; limit?: number }) => Promise<unknown[]>;
  acknowledge?: (input: {
    orgId: string;
    releaseId: string;
    reason: string;
    checksVersion?: string;
    actorId: string;
  }) => Promise<{ recorded: true }>;
}) {
  const store = deps.store;
  const service: TenantDirectoryService = createTenantDirectoryService(store);
  return {
    service,
    routes: createTenantDirectoryRoutes(
      service,
      deps.verdict,
      deps.rollback,
      deps.softDelete,
      deps.purge,
      deps.purgeStatus,
      deps.history,
      deps.acknowledge,
    ),
  };
}
