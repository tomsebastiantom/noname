import { randomUUID } from "node:crypto";
import { injectTraceCarrier } from "../../platform/bullmq-trace";
import { DEFAULT_RETRY_POLICY, toBullmqRetry } from "../../platform/retry-policy";
import { noteSwallowed } from "../../platform/swallowed";
import type { TenantSettingsService } from "../documents/ports";
import type { CatalogBuildStore } from "./adapters/build-store";
import type { ClientBundleResolver, TenantCatalogService, TenantManifest } from "./ports";
import { getCatalogBuildQueue } from "./queue";

export interface TenantCatalogDeps {
  buildStore: CatalogBuildStore;
  /** The install aggregate — the manifest projects its enabled rows (EXT-04). */
  extensionInstalls: { enabledNames(orgId: string): Promise<string[]> };
  /** Optional in tests: without it the manifest reports no extensions. */
  tenantSettings?: Pick<TenantSettingsService, "get" | "upsert">;
  /** Release pointer projection; without it `private` falls back to the tenant's own built entry. */
  clientBundle?: ClientBundleResolver;
}

const DEFAULT_PLATFORM = { version: "1", hash: "init" };

/**
 * The manifest is composed, never read from a store (docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md):
 *
 *   platform   ← release pointer (platformVersion + client_bundle digest), else `1/init`
 *   extensions ← tenant settings (authoritative, in-process cached)
 *   private    ← release pointer's client_bundle, else the tenant's own built entry
 *
 * Every read is defensive: a settings or release failure degrades to the default manifest instead of
 * failing the storefront boot. That is the same rule the old cache had, applied to real sources.
 */
export function createTenantCatalogService(deps: TenantCatalogDeps): TenantCatalogService {
  const { buildStore, extensionInstalls, tenantSettings, clientBundle } = deps;

  async function settingsFor(orgId: string) {
    if (!tenantSettings) return null;
    try {
      return await tenantSettings.get(orgId);
    } catch (cause) {
      noteSwallowed("tenant.service#2", cause);
      return null;
    }
  }

  async function bundleFor(orgId: string) {
    if (!clientBundle) return null;
    try {
      return await clientBundle(orgId);
    } catch (cause) {
      noteSwallowed("tenant.service", cause);
      return null;
    }
  }

  return {
    async getManifest(orgId): Promise<TenantManifest> {
      const [settings, bundle, extensions] = await Promise.all([
        settingsFor(orgId),
        bundleFor(orgId),
        extensionInstalls.enabledNames(orgId).catch(() => [] as string[]),
      ]);

      // A release owns the bundle when one is assigned; the tenant's own built entry is the fallback.
      const remote = bundle
        ? { name: "release", url: bundle.url, hash: bundle.hash, version: bundle.version }
        : (settings?.privateEntry ?? undefined);

      return {
        platform: bundle
          ? { version: bundle.platformVersion, hash: bundle.hash }
          : { ...DEFAULT_PLATFORM },
        extensions,
        ...(remote ? { private: remote } : {}),
      };
    },

    async publishComponent(orgId, name, source) {
      const buildId = randomUUID();

      await buildStore.setBuildStatus(buildId, "pending");

      const queue = getCatalogBuildQueue();
      await queue.add(
        `build-${orgId}-${name}`,
        {
          buildId,
          orgId,
          name,
          source,
          ...injectTraceCarrier(),
        },
        // A build takes minutes; retrying sooner than the policy's base delay would just queue duplicates.
        { ...toBullmqRetry({ ...DEFAULT_RETRY_POLICY, delayMs: 5_000 }) },
      );

      return { buildId };
    },

    async getBuildStatus(_orgId, buildId) {
      return buildStore.getBuildStatus(buildId);
    },

    async removeComponent(orgId, _name) {
      if (!tenantSettings) return;
      // Clearing `privateEntry` is an explicit null, not an omission — the adapter distinguishes them.
      const current = await tenantSettings.get(orgId);
      const { id: _id, orgId: _currentOrg, ...rest } = current;
      await tenantSettings.upsert(orgId, { ...rest, privateEntry: null });
    },
  };
}
