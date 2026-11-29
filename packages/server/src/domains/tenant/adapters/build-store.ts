import type { BuildStatus } from "../ports";
import { createRedisBuildStore } from "./redis-build-store";

/**
 * Catalog build status — the transient half that used to share a store with the manifest.
 *
 * The manifest itself is no longer stored (see docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md); what
 * remains here is the status of an in-flight or finished build, which is genuinely ephemeral and is
 * polled by `GET /api/tenants/:id/builds/:buildId`.
 */
export interface CatalogBuildStore {
  setBuildStatus(
    buildId: string,
    status: BuildStatus["status"],
    result?: BuildStatus["result"],
  ): Promise<void>;
  getBuildStatus(buildId: string): Promise<BuildStatus | null>;
}

export function createCatalogBuildStore(): CatalogBuildStore {
  if (process.env.MANIFEST_STORE === "memory") {
    return createInMemoryBuildStore();
  }
  return createRedisBuildStore();
}

export function createInMemoryBuildStore(): CatalogBuildStore {
  const builds = new Map<string, BuildStatus>();

  return {
    async setBuildStatus(buildId, status, result) {
      builds.set(buildId, { status, result });
    },
    async getBuildStatus(buildId) {
      return builds.get(buildId) ?? null;
    },
  };
}
