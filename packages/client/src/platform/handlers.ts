import { defineRegistry } from "@json-render/react";
import { coreActionHandlers } from "../core/actions";
import { catalog } from "./catalog";

/**
 * Action handlers, shared by every surface (CLI-05).
 *
 * These used to be destructured from `platform/registry.ts`, so the storefront's shell imported the module that also
 * imports the admin component map — which is how the admin set ended up in the tenant bundle graph. Handlers are built
 * from the catalogue's *actions* and never touch a component, so they live here and both surfaces import this module
 * directly.
 *
 * Handlers use path-based setState (json-render store); catalog types expect React setState.
 */
export const { handlers } = defineRegistry(catalog, {
  actions: coreActionHandlers as never,
});
