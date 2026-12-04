import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import {
  adminActionSchemas,
  type adminComponentSchemas,
  catalogSchemasFor,
  coreActionSchemas,
  type coreComponentSchemas,
} from "@noname/catalog";

/**
 * Platform catalog — core + admin. Extensions merge at runtime via manifest.
 *
 * The node-safe schemas are imported from `@noname/catalog` directly, not through the client's re-export shims under
 * `src/admin/`: those shims were the last `src/admin` modules in the storefront's initial graph, and the rspack `admin`
 * cache group (`chunks: "all"`, one fixed chunk name) folds every `src/admin` module — components included — into the
 * chunk it feeds from the initial graph. `CLI-05`: with no `src/admin` module in that graph, the admin chunk is async.
 */
export const catalog = defineCatalog(schema, {
  // The catalogue owns the renderer vocabulary and the merge order (CAT-03); this surface names the groups it renders.
  components: catalogSchemasFor(["renderer", "core", "admin"]) as typeof coreComponentSchemas &
    typeof adminComponentSchemas,
  actions: { ...coreActionSchemas, ...adminActionSchemas },
});
