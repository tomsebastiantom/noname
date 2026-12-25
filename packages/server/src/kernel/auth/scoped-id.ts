import { ValidationError } from "../errors/domain-error";

/**
 * The wire form of a tenant-local authorization object id: `${orgId}:${slug}`.
 *
 * Keto namespaces are global, so tenant isolation lives in the id. A value that already
 * carries the current org's prefix is accepted for rewrite/read paths; any other colon form
 * is ambiguous and is rejected instead of silently addressing another tenant's object.
 */
export function scopedId(orgId: string, id: string): string {
  if (id.startsWith(`${orgId}:`)) return id;
  if (id.includes(":")) {
    throw new ValidationError("id", "Scoped id belongs to a different organization");
  }
  return `${orgId}:${id}`;
}

export function isScopedId(id: string): boolean {
  return id.includes(":");
}
