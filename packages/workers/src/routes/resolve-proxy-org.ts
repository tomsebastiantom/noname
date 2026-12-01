import { storeSlugFromHost } from "@noname/shared";
import { resolveSite } from "../resolve-slug";
import type { Env } from "../types";
import { siteIdFromPath } from "./site-id-from-path";

/**
 * Tenant org for the edge → API proxy. Host/path slug beats a JWT org (the ZITADEL claim is not the app tenant).
 *
 * Returns an outcome instead of an empty string: "no tenant here" and "the origin is down" must not collapse into
 * the same 400 (WRK-07).
 */
export type ProxyOrgResolution =
  | { kind: "resolved"; orgId: string }
  | { kind: "missing" }
  // Undefined when retrying cannot help (a contract violation is fixed by deploying, not by asking again).
  | { kind: "unavailable"; retryAfterSeconds?: number };

export async function resolveProxyOrg(
  env: Env,
  pathname: string,
  host: string,
  jwtOrgId: string | undefined,
  headerOrgId: string | undefined,
): Promise<ProxyOrgResolution> {
  const fromPath = siteIdFromPath(pathname);
  if (fromPath) {
    const resolution = await resolveSite(env, fromPath);
    if (resolution.kind === "found") return { kind: "resolved", orgId: resolution.orgId };
    if (resolution.kind === "unavailable") {
      return { kind: "unavailable", retryAfterSeconds: resolution.failure.retryAfterSeconds };
    }
  }

  const slug = storeSlugFromHost(host);
  if (slug) {
    const resolution = await resolveSite(env, slug);
    if (resolution.kind === "found") return { kind: "resolved", orgId: resolution.orgId };
    if (resolution.kind === "unavailable") {
      return { kind: "unavailable", retryAfterSeconds: resolution.failure.retryAfterSeconds };
    }
  }

  if (jwtOrgId?.trim()) return { kind: "resolved", orgId: jwtOrgId.trim() };
  if (headerOrgId?.trim()) return { kind: "resolved", orgId: headerOrgId.trim() };
  return { kind: "missing" };
}
