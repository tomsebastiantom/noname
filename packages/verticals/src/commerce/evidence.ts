import { COMMERCE_PERMISSION_KEYS } from "./manifest";

/**
 * Which evidence rows the commerce vertical writes, and who may read them (VER-03, item 3).
 *
 * The map lived in `bootstrap.ts`, inside the evidence domain's options — so core named four commerce record types and
 * two commerce subject types, and a new commerce record needed a core edit to be readable. The vertical owns its
 * vocabulary; the composition root merges it.
 *
 * The permission is the manifest's key (VER-03 item 7): the vertical declares the name once, and this map reads it.
 */
export const commerceEvidencePermissions = {
  recordTypes: {
    "commerce.order.created": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
    "commerce.order.cancelled": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
    "commerce.order.fulfilled": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
    "commerce.payment.receipt": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
  },
  subjectTypes: {
    "commerce.order": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
    "commerce.payment": COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
  },
} as const;
