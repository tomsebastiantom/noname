import { defineCatalog } from "@json-render/core";
import { defineRegistry } from "@json-render/react";
import { schema } from "@json-render/react/schema";
import { actionContracts } from "@noname/catalog";
import { commerceActions } from "./actions";
import { commerceActionSchemas, commerceComponentSchemas } from "./catalog-schemas";
import { commerceComponents } from "./components";

import { commerceLifecycle } from "./lifecycle";

const catalog = defineCatalog(schema, {
  components: commerceComponentSchemas,
  actions: commerceActionSchemas,
});

/**
 * Spec-facing action handlers.
 *
 * json-render actions resolve to `void`; the order mutations return the updated row for component code to use,
 * so they are exposed through `commerceActions` there and wrapped here. Every declared action has a handler, and
 * every handler corresponds to a declared action — the manifest is the statement of what commerce may do (EXT-03).
 */
export const { registry, handlers } = defineRegistry(catalog, {
  components: commerceComponents,
  actions: {
    addToCart: commerceActions.addToCart,
    updateCartItem: commerceActions.updateCartItem,
    mergeGuestCart: commerceActions.mergeGuestCart,
    checkout: commerceActions.checkout,
    loadPublishedContent: commerceActions.loadPublishedContent,
    loadOrdersAdmin: async (params) => {
      await commerceActions.loadOrdersAdmin(params as never);
    },
    loadOrderDetail: async (params) => {
      await commerceActions.loadOrderDetail(params as never);
    },
    cancelOrder: async (params) => {
      await commerceActions.cancelOrder(params as never);
    },
    fulfillOrder: async (params) => {
      await commerceActions.fulfillOrder(params as never);
    },
    refundOrder: async (params) => {
      await commerceActions.refundOrder(params as never);
    },
  },
});

export { commerceActionSchemas, commerceComponentSchemas };
export const lifecycle = commerceLifecycle;

/** Commerce supplies a listing-aware Pagination instead of the generic control; declared, not hardcoded. */
export const catalogOverrides = ["Pagination"] as const;

/** Commerce's authority: the permissions its declared actions require. */
export const permissions = [
  ...new Set(Object.values(actionContracts).map((contract) => contract.permission)),
].sort();

/** The host API generation these components and actions were written against. */
export const hostApiVersion = "1";
