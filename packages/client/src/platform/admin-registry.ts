import { adminComponents } from "../admin/registry";
import { createPlatformRegistry } from "./registry";

/**
 * The admin surface's registry: the storefront vocabulary plus the admin set (CLI-05).
 *
 * This module is the only static importer of `admin/registry.ts`, and it is only reachable through a dynamic import
 * (`platformRegistryFor("admin")` in `catalog-loader.ts`) — so the admin components are not in the storefront's graph.
 * Building it also asserts that every admin catalogue name has an implementation here; a missing one throws at load
 * instead of leaving a blank block in a panel.
 */
export const adminRegistry = createPlatformRegistry({
  surface: "admin",
  components: adminComponents,
});
