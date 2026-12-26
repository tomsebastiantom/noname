import { ConflictError } from "../../../kernel/errors/domain-error";
import { uniqueViolationConstraint } from "../../../kernel/errors/postgres-errors";

/**
 * One live, non-archived `notification_email` row per `(org_id, lower(btrim(template_key)))`.
 *
 * The invariant belongs to the documents table, not to the provisioning ensurer's advisory lock:
 * tenant content create/update/publish and preview promotion can write these rows without taking the
 * provisioning lock. The partial unique index is the durable authority; the lock only serializes
 * the ensurer's own read-modify-write.
 */
export const NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX = "documents_notification_email_live_key_unique";

/** Machine-readable on a typed 409 so callers (the ensurer) can tell this conflict from any other. */
export const NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON = "notification_template_key_live";

/**
 * Canonical template key: the same `lower(btrim(...))` normalisation as the unique index. Postgres
 * `btrim(text)` trims ASCII spaces only (`" "` is its default character set), so the JS helper
 * trims exactly spaces instead of every Unicode whitespace character; `lower`/`toLowerCase` agree
 * for every identifier the product uses.
 */
export function normalizeNotificationTemplateKey(value: unknown): string {
  return String(value ?? "")
    .replace(/^ +| +$/g, "")
    .toLowerCase();
}

export function notificationTemplateKeyConflict(
  orgId: string,
  context: Record<string, unknown> = {},
): ConflictError {
  return new ConflictError(
    "A live notification email template with this template_key already exists — rename or archive the other template first",
    { reason: NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON, orgId, ...context },
  );
}

/** True when a raw Postgres 23505 came from the live template-key index. */
export function isNotificationTemplateKeyUniqueViolation(error: unknown): boolean {
  return uniqueViolationConstraint(error) === NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX;
}

/**
 * True for either the typed conflict the adapter raises or a raw 23505 from the same index. The
 * ensurer accepts both so a caller that hands it a raw storage error still re-lists instead of
 * failing the provisioning step or duplicating the welcome row.
 */
export function isNotificationTemplateKeyConflict(error: unknown): boolean {
  if (isNotificationTemplateKeyUniqueViolation(error)) return true;
  const candidate = error as { code?: unknown; details?: unknown } | null;
  const details = candidate?.details;
  return (
    candidate?.code === "CONFLICT" &&
    typeof details === "object" &&
    details !== null &&
    (details as { reason?: unknown }).reason === NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON
  );
}

/**
 * Translate the template-key 23505 into the documents domain's typed conflict at the adapter
 * boundary; every other error is rethrown unchanged (identity preserved).
 */
export function throwIfNotificationTemplateKeyConflict(
  error: unknown,
  orgId: string,
  context: Record<string, unknown> = {},
): never {
  if (isNotificationTemplateKeyUniqueViolation(error)) {
    throw notificationTemplateKeyConflict(orgId, context);
  }
  throw error;
}
