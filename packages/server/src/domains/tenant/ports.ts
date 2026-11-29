import type { CatalogManifestRemote } from "@noname/documents";

/** One definition, in `@noname/documents`; re-exported so existing imports keep their path. */
export type { CatalogManifestRemote };

/**
 * The manifest is a **computed view**, not a stored document (docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md).
 *
 * - `platform` comes from the release pointer (or `1/init` without one),
 * - `extensions` comes from tenant settings,
 * - `private` comes from the release pointer's `client_bundle`, else the tenant's own built entry.
 */
export interface TenantManifest {
  platform: { version: string; hash: string };
  /** Enabled first-party extension bundles (e.g. "commerce"). */
  extensions: string[];
  private?: CatalogManifestRemote;
}

/**
 * The client's boot document: the manifest plus the public key that lets an anonymous browser call the
 * storefront's scoped endpoints. Response-only — the key is never stored on the manifest.
 */
export interface TenantBootstrap extends TenantManifest {
  publishableKey: string | null;
}

export interface BuildStatus {
  status: "pending" | "running" | "completed" | "failed";
  result?: {
    remoteEntry?: { filename: string; url: string };
    hash?: string;
    error?: string;
  };
}

export interface TenantCatalogService {
  /** Compose the manifest from durable sources. Never reads a stored manifest. */
  getManifest(orgId: string): Promise<TenantManifest>;
  /** Enqueue a catalog build job. Returns the build ID for status polling. */
  publishComponent(orgId: string, name: string, source: string): Promise<{ buildId: string }>;
  /** Check the status of a catalog build. */
  getBuildStatus(orgId: string, buildId: string): Promise<BuildStatus | null>;
  /** Clear the tenant's own remote entry (the release pointer, if any, is untouched). */
  removeComponent(orgId: string, name: string): Promise<void>;
}

/** Resolves the client bundle URL a tenant should load (D1 C1). Null means "keep the stored manifest". */
export type ClientBundleResolver = (orgId: string) => Promise<{
  url: string;
  hash: string;
  version: string;
  platformVersion: string;
} | null>;
