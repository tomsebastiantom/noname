import { WELCOME_NOTIFICATION_TEMPLATE_KEY } from "@noname/notification-defaults";

/**
 * Notification trigger keys — the one spelling.
 *
 * The fixture docs said `form.submitted` while the seeder stored `form-submitted` and the forms fan-out called
 * `notify({ trigger: "form-submitted" })`. The runtime agreed with itself; the literals did not, which is exactly
 * how a template key drifts away from the trigger that resolves to it.
 *
 * These are plain data (no imports) so both the fixtures and the seeder can use one source.
 */
export const NOTIFICATION_TRIGGERS = {
  welcome: WELCOME_NOTIFICATION_TEMPLATE_KEY,
  formSubmitted: "form-submitted",
  formConfirmation: "form-confirmation",
  agentTaskComplete: "agent-task-complete",
  agentReviewRequested: "agent-review-requested",
} as const;

export type NotificationTrigger =
  (typeof NOTIFICATION_TRIGGERS)[keyof typeof NOTIFICATION_TRIGGERS];
