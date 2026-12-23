import { LAYOUT_CATALOGUE } from "@noname/layout-defaults";

const RESERVED_PREFIXES = ["/admin", "/api", "/account"] as const;

function patternFor(declared: string): RegExp {
  return new RegExp(
    `^${declared
      .split("/")
      .map((segment) =>
        segment.startsWith(":") ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join("/")}$`,
  );
}

/**
 * Whether a tenant route path would be shadowed by the platform: the admin/API/account namespaces or a
 * path reserved by the layout catalogue (login, signup, callback, shared form paths, ...). Route writes
 * enforce this for every caller, not just the page-creation composer.
 */
export function isReservedRoutePath(path: string): boolean {
  if (RESERVED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
    return true;
  }
  return LAYOUT_CATALOGUE.some((entry) =>
    (entry.paths ?? []).some((declared) => {
      if (declared.prefix) {
        return path === declared.path || path.startsWith(`${declared.path}/`);
      }
      return declared.path.includes(":")
        ? patternFor(declared.path).test(path)
        : declared.path === path;
    }),
  );
}
