import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import { adminComponentSchemas } from "./admin-components";
import { commerceComponentSchemas } from "./commerce";
import { coreComponentSchemas } from "./core";
import { editorComponentSchemas } from "./editor-components";

/**
 * Every catalog component the platform ships: the renderer vocabulary (shadcn) plus core, commerce, admin and editor shells (CAT-03).
 *
 * shadcn is spread **first** so a platform schema wins a name conflict — measured, the only conflict today is `Pagination`. Deriving the map here is what
 * removes the hand-kept 36-name copy the finding warned would go stale on a shadcn bump.
 */
export const catalogComponentSchemas = {
  ...shadcnComponentDefinitions,
  ...coreComponentSchemas,
  ...commerceComponentSchemas,
  ...adminComponentSchemas,
  ...editorComponentSchemas,
};

export type CatalogComponentType = keyof typeof catalogComponentSchemas;
