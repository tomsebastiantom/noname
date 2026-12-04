import type { VerticalManifest } from "@noname/auth";

/**
 * The commerce vertical's permission vocabulary (VER-03 item 7, RFC-VERTICAL-PERMISSIONS).
 *
 * These two names used to live in `@noname/auth`'s kernel constant file, so one vertical's vocabulary
 * was authored by the platform and nothing recorded who owned what. They live here now: the manifest
 * declares them, `@noname/auth` validates the declaration at boot, and a collision with a core
 * permission, a second owner, or an ungranted name aborts startup instead of surfacing as a silent deny.
 *
 * The string values are unchanged on purpose — this is a home change, not a rename, so existing
 * ZITADEL/Keto role scopes keep resolving.
 *
 * Declaration is a name registration, never a grant: what a role *may do* is still resolved per request.
 */

/** The keys this vertical owns, so its own code and its consumers name the manifest, not a copy. */
export const COMMERCE_PERMISSION_KEYS = {
  ORDERS_VIEW: "commerce:orders_view",
  ORDERS_MANAGE: "commerce:orders_manage",
} as const;

/**
 * The role keys this vertical declares.
 *
 * Exported because the provisioning has to grant them by name (`scripts/init` creates them, the seed
 * grants them); a rename here then reaches the grant instead of leaving a grant to a role nobody
 * declares.
 */
export const COMMERCE_ROLE_KEYS = {
  VIEWER: "commerce:viewer",
  OPERATOR: "commerce:operator",
} as const;

/**
 * The commerce manifest, static and literal-typed.
 *
 * `commerce:viewer` is the read bundle an analyst/operator needs to see orders at all;
 * `commerce:operator` adds the cancel/fulfill commands and never implies refunds.
 */
export const commerceManifest = {
  id: "commerce",
  permissions: [
    {
      key: COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
      description: "Commerce order and payment evidence read access",
    },
    {
      key: COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
      description: "Cancel/fulfill orders; does not imply refunds",
    },
  ],
  roles: {
    [COMMERCE_ROLE_KEYS.VIEWER]: [COMMERCE_PERMISSION_KEYS.ORDERS_VIEW],
    [COMMERCE_ROLE_KEYS.OPERATOR]: [
      COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
      COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
    ],
  },
} as const satisfies VerticalManifest;
