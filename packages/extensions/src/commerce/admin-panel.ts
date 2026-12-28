import { specProps } from "@noname/documents";
import { COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce/manifest";
import type { ExtensionAdminContribution } from "../admin-panels";

/**
 * The commerce extension's admin panel.
 *
 * Owned here (not in the platform catalogue) so enabling/disabling commerce is the only thing that decides whether
 * the Orders panel, its route, its sidebar item and its overview card exist for an org.
 */
export const ordersAdminLabels = {
  loadingLabel: "Loading orders…",
  emptyLabel: "No orders match these filters.",
  refreshLabel: "Refresh",
  refreshingLabel: "Refreshing…",
  forbiddenLabel: "Orders require the commerce orders view or manage permission.",
  orderColumnHeader: "Order",
  amountColumnHeader: "Amount",
  currencyColumnHeader: "Currency",
  paymentColumnHeader: "Payment",
  dateColumnHeader: "Order date",
  detailsTitle: "Order details",
  detailsDescription: "Immutable commerce evidence linked to this order.",
  linksTitle: "Related evidence",
  linksLoadingLabel: "Loading related evidence…",
  noLinksLabel: "No related evidence links.",
  searchLabel: "Search orders",
  searchPlaceholder: "Order reference or payment reference",
  statusFilterLabel: "Order status",
  allStatusLabel: "All statuses",
  paidStatusLabel: "Paid",
  cancelledStatusLabel: "Cancelled",
  fulfilledStatusLabel: "Fulfilled",
  unfulfilledStatusLabel: "Unfulfilled",
  currencyFilterLabel: "Currency code",
  createdAfterLabel: "Created after",
  createdBeforeLabel: "Created before",
  applyFiltersLabel: "Apply filters",
  clearFiltersLabel: "Clear filters",
  cancelFormCloseLabel: "Close",
  nextPageLabel: "Next page",
  previousPageLabel: "Previous page",
  orderRefLabel: "Order reference",
  statusLabel: "Order status",
  paymentStatusLabel: "Payment status",
  fulfillmentStatusLabel: "Fulfillment status",
  lineItemsTitle: "Purchased items",
  itemLabel: "Item",
  quantityLabel: "Quantity",
  unitPriceLabel: "Unit price",
  lineTotalLabel: "Line total",
  noLineItemsLabel: "No purchased line items are available.",
  cancelButtonLabel: "Cancel order",
  cancelReasonLabel: "Reason for cancellation",
  cancelConfirmLabel: "Cancel this order?",
  cancelConsequenceTemplate:
    "This is final: the order becomes {state} and cannot be reopened. Cancelling does not issue a refund.",
  cancelDialogConfirmLabel: "Yes, cancel order",
  cancellingLabel: "Cancelling…",
  fulfillButtonLabel: "Mark fulfilled",
  fulfillmentReferenceLabel: "Fulfillment reference",
  carrierLabel: "Carrier",
  trackingNumberLabel: "Tracking number",
  fulfillConfirmLabel: "Mark this order fulfilled?",
  fulfillConsequenceTemplate:
    "This is final: the order becomes {state} and cannot be changed afterwards.",
  fulfillDialogConfirmLabel: "Yes, mark fulfilled",
  fulfillingLabel: "Saving fulfillment…",
  refundButtonLabel: "Request refund",
  refundConfirmLabel: "Request a refund for this order?",
  refundDialogConfirmLabel: "Yes, request refund",
  refundConsequenceTemplate:
    "The refund request is sent to the payment provider. The order enters {state} until the provider reports the outcome: it becomes {refundedState}, or it returns to {paidState} if the provider declines. The request cannot be cancelled from this screen.",
  refundReasonLabel: "Refund reason (optional)",
  refundAmountLabel: "Refund amount (minor units)",
  refundAmountInvalidLabel:
    "Enter a positive whole number of minor units, or leave the amount blank to refund the full order amount.",
  refundAmountSummaryLabel: "Amount to refund",
  refundFullAmountLabel: "Full order amount (default)",
  refundPendingStatusLabel: "Refund pending",
  refundedStatusLabel: "Refunded",
  refundingLabel: "Submitting refund…",
  consequenceResultLabel: "Resulting status",
  actionSuccessLabel: "Order updated.",
  reasonRequiredLabel: "Enter a cancellation reason of at least 3 characters.",
  evidenceRecordsLabel: "Immutable order evidence",
  partialDetailsLabel:
    "This legacy order has a partial snapshot; some totals or items may be unavailable.",
  staleRevisionLabel:
    "The order changed since it was opened. Latest details and results were refreshed.",
};

const ordersPanelSpec = {
  root: "panel",
  elements: {
    panel: {
      type: "StackBase",
      props: specProps({ direction: "column", gap: 16, align: "stretch" }, {}),
      children: ["ordersAdmin"],
    },
    ordersAdmin: {
      type: "OrdersAdmin",
      props: specProps(
        {},
        {
          title: "Orders",
          description: "Browse paid commerce orders and inspect their immutable evidence links.",
          ...ordersAdminLabels,
        },
      ),
      children: [],
    },
  },
};

export const commerceAdminContribution: ExtensionAdminContribution = {
  panels: [
    {
      key: "admin_orders",
      path: "/admin/orders",
      prefix: true,
      adminRouteId: "orders",
      component: "OrdersAdmin",
      permission: { all: [COMMERCE_PERMISSION_KEYS.ORDERS_VIEW] },
      spec: ordersPanelSpec,
      nav: {
        section: "nav",
        id: "orders",
        label: "Orders",
        description: "Browse paid commerce orders and inspect their immutable evidence links.",
      },
      menu: {
        menuId: "admin.sidebar",
        groupId: "primary",
        nodeId: "orders",
        label: "Orders",
        icon: "order",
        order: 70,
      },
    },
  ],
  overviewProbes: [
    {
      id: "orders_paid",
      capability: "commerce.orders.search",
      input: { status: "paid", limit: 50 },
      href: "/admin/orders",
      label: "Paid orders awaiting fulfilment",
      description: "Paid orders that have not been marked fulfilled yet.",
    },
    {
      id: "orders_refund_pending",
      capability: "commerce.orders.search",
      input: { status: "refund_pending", limit: 50 },
      href: "/admin/orders",
      label: "Refunds waiting for confirmation",
      description: "Refunds submitted to the provider that have not settled yet.",
    },
  ],
};
