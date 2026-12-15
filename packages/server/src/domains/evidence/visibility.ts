import { PERMISSIONS, type PermissionName } from "@noname/auth";
import type { EvidenceAuditEvent } from "./ports";

/**
 * The subject-type → read-permission map for tenant audit rows.
 *
 * Core owns its three subject types; a vertical contributes its own (commerce.order / commerce.payment → orders_view).
 * One factory so the `/api/evidence/audit` route and the admin overview cannot disagree about who may read a row.
 */
export function evidenceAuditSubjectPermissions(
  verticalSubjectTypes: Readonly<Record<string, PermissionName>> = {},
): Record<string, PermissionName> {
  return {
    ...verticalSubjectTypes,
    "tenant.storefront": PERMISSIONS.AUDIT_READ,
    "platform.environment": PERMISSIONS.AUDIT_READ,
    "platform.release_channel": PERMISSIONS.AUDIT_READ,
  };
}

/**
 * Keep only the audit rows the caller's permission set may read.
 *
 * A subject type the map does not name is visible to any audit reader; a mapped subject requires that permission.
 * The permission check is cached per permission because the route's check is async and the list can be a page of
 * rows sharing one subject type.
 */
export async function filterVisibleAudit(
  events: readonly EvidenceAuditEvent[],
  subjectPermissions: Readonly<Record<string, PermissionName>> | undefined,
  can: (permission: PermissionName) => boolean | Promise<boolean>,
): Promise<EvidenceAuditEvent[]> {
  const cache = new Map<PermissionName, boolean>();
  const visible: EvidenceAuditEvent[] = [];
  for (const event of events) {
    const permission = subjectPermissions?.[event.subjectType];
    if (!permission) {
      visible.push(event);
      continue;
    }
    let allowed = cache.get(permission);
    if (allowed === undefined) {
      allowed = await can(permission);
      cache.set(permission, allowed);
    }
    if (allowed) visible.push(event);
  }
  return visible;
}
