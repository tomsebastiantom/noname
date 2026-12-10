/**
 * The action catalog for admin/security audit. Names are part of the audit contract: a rename is a data migration,
 * not a refactor. New actions add a constant here and a tier in the policy document.
 */
export const AUDIT_ACTIONS = {
  avatarVisibilityChanged: "auth.avatar_visibility_changed",
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];
