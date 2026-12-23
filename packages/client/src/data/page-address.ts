import { routeRouteTable } from "@noname/contracts";
import { apiFetchDataOptionalParsed } from "../lib/api";
import { isPlatformPath } from "../platform-routes";

/**
 * A page address is the page's public path. Platform paths and the API namespace are not tenant pages; the
 * composer refuses them before a run starts, and the publish path must recheck the same rule on the server.
 */
export function isReservedPageAddress(path: string): boolean {
  return isPlatformPath(path) || path === "/api" || path.startsWith("/api/");
}

/**
 * Resolve a live route by path + locale. `null` means no published route owns that address; a 404 from the
 * resolve endpoint is an answer, not an error. The server remains the authority when a route is written.
 */
export async function resolvePageAddress(path: string, locale: string, init: RequestInit = {}) {
  const query = new URLSearchParams({ path, locale }).toString();
  return apiFetchDataOptionalParsed(
    `${routeRouteTable.resolve.path}?${query}`,
    routeRouteTable.resolve.response,
    init,
  );
}
