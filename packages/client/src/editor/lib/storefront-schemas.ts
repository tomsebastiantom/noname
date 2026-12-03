import { catalogSchemasFor } from "@noname/catalog";
import type { ZodType } from "zod";

export type CatalogComponentSchemaEntry = {
  props: ZodType;
  description?: string;
  slots?: string[];
};

/** Storefront catalog component schemas (core layout + commerce extensions). */
export const storefrontComponentSchemas: Record<string, CatalogComponentSchemaEntry> = {
  // Scoped to what a storefront renders (CAT-03): the catalogue owns the merge, so this map cannot drift from the renderer's vocabulary or from core.
  ...(catalogSchemasFor(["renderer", "core", "commerce"]) as Record<
    string,
    CatalogComponentSchemaEntry
  >),
};
