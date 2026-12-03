import { randomUUID } from "node:crypto";
import { DEFAULT_RETRY_POLICY, toBullmqRetry } from "@noname/retry";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import { injectTraceCarrier } from "../../platform/bullmq-trace";
import { noteSwallowed } from "../../platform/swallowed";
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

  async function _settingsFor(orgId: string) {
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
      // `settingsFor` is deliberately not read here any more: it existed only to supply the `private` payload, which the decision removes (EXT-01).
      const [bundle, extensions] = await Promise.all([
        bundleFor(orgId),
        extensionInstalls.enabledNames(orgId).catch(() => [] as string[]),
      ]);

      // EXT-01: no `private` payload is composed. A remote extension bundle is only meaningful to a host that can run one; the extensions are disabled by decision,
      // and sending the URL anyway would be an instruction the client cannot follow. When a host decision is taken, this is where its payload returns.

      return {
        platform: bundle
          ? { version: bundle.platformVersion, hash: bundle.hash }
          : { ...DEFAULT_PLATFORM },
        extensions,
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
