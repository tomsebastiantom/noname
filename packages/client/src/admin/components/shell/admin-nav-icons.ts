/**
 * Icon presentation for admin navigation links. The menu link's `icon` is authoritative; a
 * missing/null icon uses the generic fallback. There is no route-path icon map: icons move with the
 * navigation node, not the route record.
 */
export function adminNavIcon(icon: string | null | undefined): string {
  return icon ?? "panels";
}
