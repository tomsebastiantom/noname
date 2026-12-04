import { PERMISSIONS, type PermissionKey } from "@noname/auth";

/**
 * Action → capability contracts.
 *
 * An action name is a client-side handler; a capability is the server-side command/query with a permission.
 * This table is the only place that links them, so M2 can ask “is the action wired to a capability that
 * exists, belongs to an installed extension, and declares the permission we expect?”.
 *
 * Only actions that actually cross into a capability are listed. Cart actions and `loadPublishedContent`
 * call public storefront routes, not capabilities, so they have no contract.
 */

export type ActionContract = {
  capability: string;
  extension: string;
  /** Permission the capability is expected to declare (drift between this and the registry is a failure). Typed, so a rename is a compile error rather than a
   * runtime eval failure (VER-03). */
  permission: PermissionKey;
  /**
   * Roles for whom this action exists. Mandatory: eval checks that at least one of these roles holds the
   * permission. Validated against the platform role list at import (see @noname/eval).
   */
  audience: readonly string[];
};

export const actionContracts: Record<string, ActionContract> = {
  checkout: {
    capability: "commerce.checkout",
    extension: "commerce",
    permission: "storefront:view",
    audience: ["customer"],
  },
  loadOrdersAdmin: {
    capability: "commerce.orders.search",
    extension: "commerce",
    permission: PERMISSIONS.COMMERCE_ORDERS_VIEW,
    audience: ["admin", "editor", "analyst"],
  },
  loadOrderDetail: {
    capability: "commerce.orders.get",
    extension: "commerce",
    permission: PERMISSIONS.COMMERCE_ORDERS_VIEW,
    audience: ["admin", "editor", "analyst"],
  },
  cancelOrder: {
    capability: "commerce.orders.cancel",
    extension: "commerce",
    permission: PERMISSIONS.COMMERCE_ORDERS_MANAGE,
    audience: ["admin"],
  },
  fulfillOrder: {
    capability: "commerce.orders.fulfill",
    extension: "commerce",
    permission: PERMISSIONS.COMMERCE_ORDERS_MANAGE,
    audience: ["admin"],
  },
  refundOrder: {
    capability: "commerce.orders.refund",
    extension: "commerce",
    permission: PERMISSIONS.COMMERCE_ORDERS_MANAGE,
    audience: ["admin"],
  },
};

export function actionContract(name: string): ActionContract | null {
  return actionContracts[name] ?? null;
}
