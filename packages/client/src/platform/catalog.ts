import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { catalogSchemasFor } from "@noname/catalog";
import { adminActionSchemas, type adminComponentSchemas } from "../admin/catalog-schemas";
import { coreActionSchemas, type coreComponentSchemas } from "../core/catalog-schemas";

/** Platform catalog — core + admin. Extensions merge at runtime via manifest. */
export const catalog = defineCatalog(schema, {
  // The catalogue owns the renderer vocabulary and the merge order (CAT-03); this surface names the groups it renders.
  components: catalogSchemasFor(["renderer", "core", "admin"]) as typeof coreComponentSchemas &
    typeof adminComponentSchemas,
  actions: { ...coreActionSchemas, ...adminActionSchemas },
});
