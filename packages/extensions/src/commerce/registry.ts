import { defineCatalog } from "@json-render/core";
import { defineRegistry } from "@json-render/react";
import { schema } from "@json-render/react/schema";
import { commerceActions } from "./actions";
import { commerceActionSchemas, commerceComponentSchemas } from "./catalog-schemas";
import { commerceComponents } from "./components";

import { commerceLifecycle } from "./lifecycle";

const catalog = defineCatalog(schema, {
  components: commerceComponentSchemas,
  actions: commerceActionSchemas,
});

export const { registry, handlers } = defineRegistry(catalog, {
  components: commerceComponents,
  actions: commerceActions,
});

export { commerceActionSchemas, commerceComponentSchemas };
export const lifecycle = commerceLifecycle;

/** Commerce supplies a listing-aware Pagination instead of the generic control; declared, not hardcoded. */
export const catalogOverrides = ["Pagination"] as const;
