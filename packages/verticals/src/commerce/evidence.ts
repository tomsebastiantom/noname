import { PERMISSIONS } from "@noname/auth";

/**
 * Which evidence rows the commerce vertical writes, and who may read them (VER-03, item 3).
 *
 * The map lived in `bootstrap.ts`, inside the evidence domain's options — so core named four commerce record types and
 * two commerce subject types, and a new commerce record needed a core edit to be readable. The vertical owns its
 * vocabulary; the composition root merges it.
 */
export const commerceEvidencePermissions = {
  recordTypes: {
    "commerce.order.created": PERMISSIONS.COMMERCE_ORDERS_VIEW,
    "commerce.order.cancelled": PERMISSIONS.COMMERCE_ORDERS_VIEW,
    "commerce.order.fulfilled": PERMISSIONS.COMMERCE_ORDERS_VIEW,
    "commerce.payment.receipt": PERMISSIONS.COMMERCE_ORDERS_VIEW,
  },
  subjectTypes: {
    "commerce.order": PERMISSIONS.COMMERCE_ORDERS_VIEW,
    "commerce.payment": PERMISSIONS.COMMERCE_ORDERS_VIEW,
  },
} as const;
