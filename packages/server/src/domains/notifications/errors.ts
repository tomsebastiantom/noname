import { NotFoundError } from "../../kernel/errors/domain-error";

/**
 * The notifications loader's missing-template outcome (D-034 review P3).
 *
 * Callers that must distinguish "the tenant has no published template" from transport or contract
 * failures check this typed predicate instead of matching the English entity string themselves.
 */
export const NOTIFICATION_TEMPLATE_NOT_FOUND_ENTITY = "Notification template";

export function isMissingNotificationTemplateError(cause: unknown): boolean {
  return (
    cause instanceof NotFoundError &&
    cause.details?.entity === NOTIFICATION_TEMPLATE_NOT_FOUND_ENTITY
  );
}
