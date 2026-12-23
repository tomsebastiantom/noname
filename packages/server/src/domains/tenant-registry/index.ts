import { createTenantDirectoryRoutes, type PurgeStatusView } from "./http/api";

export type { PurgeStatusView };

import type {
  TenantDirectoryService,
  TenantDirectoryStore,
  TenantLocaleSettingsPort,
  TenantSiteDomainPort,
} from "./ports";
import { createTenantDirectoryService } from "./service";

export type {
  TenantDirectoryEntry,
  TenantDirectoryService,
  TenantLocaleSettingsPort,
  TenantSelectability,
  TenantSiteDomainPort,
} from "./ports";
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
  purgeStatus?: (input: { orgId: string }) => Promise<PurgeStatusView>;
  history?: (input: { orgId: string; limit?: number }) => Promise<unknown[]>;
  acknowledge?: (input: {
    orgId: string;
    releaseId: string;
    reason: string;
    checksVersion?: string;
    actorId: string;
  }) => Promise<{ recorded: true }>;
  /** The site identity service, for the platform operator's domain override. */
  domain?: TenantSiteDomainPort;
  /** The locale settings service, for the platform operator's locale override. */
  locales?: TenantLocaleSettingsPort;
}) {
  const store = deps.store;
  const service: TenantDirectoryService = createTenantDirectoryService(store);
  return {
    service,
    routes: createTenantDirectoryRoutes(service, {
      verdict: deps.verdict,
      rollback: deps.rollback,
      softDelete: deps.softDelete,
      purge: deps.purge,
      purgeStatus: deps.purgeStatus,
      history: deps.history,
      acknowledge: deps.acknowledge,
      domain: deps.domain,
      locales: deps.locales,
    }),
  };
}
