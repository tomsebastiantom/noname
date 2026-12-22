import {
  agentReviewRequestedEmailSpec,
  agentTaskCompleteEmailSpec,
  formConfirmationEmailSpec,
  formSubmittedEmailSpec,
  NOTIFICATION_TRIGGERS,
  welcomeEmailSpec,
} from "@noname/fixtures/notifications";

/**
 * The seeded `notification_email` entries, as data.
 *
 * Kept apart from the runner so the template contract (trigger key, category, in-app copy and
 * variables) is testable directly instead of through the seeding source text.
 */
export const notificationEmailTemplateSeeds = [
  {
    // AR-AA-NOTIFY: the review-request hook resolves this trigger to the template whose key matches.
    template_key: NOTIFICATION_TRIGGERS.agentReviewRequested,
    subject: "Drafts ready for review",
    spec: agentReviewRequestedEmailSpec,
    category: "operational",
    channels: {
      in_app: {
        title: "Drafts ready for review",
        body: "{{requester}} requested a review of {{draftCount}} draft(s) for {{runTitle}} ({{draftKinds}}). {{note}}",
        deepLink: "/admin/settings/agents/review",
      },
    },
  },
  {
    template_key: "agent-task-complete",
    subject: "Agent task complete",
    spec: agentTaskCompleteEmailSpec,
    category: "operational",
  },
  {
    template_key: "welcome",
    subject: "Welcome",
    spec: welcomeEmailSpec,
    category: "transactional",
  },
  {
    // The forms fan-out alerts the operator with `notify({ trigger: NOTIFICATION_TRIGGERS.formSubmitted })`;
    // the trigger resolves to the template whose key matches, so the key is the shared constant.
    template_key: NOTIFICATION_TRIGGERS.formSubmitted,
    subject: "New form submission",
    spec: formSubmittedEmailSpec,
    category: "operational",
  },
  {
    // A form opts into this by setting settings.confirmationTrigger to the same constant.
    template_key: NOTIFICATION_TRIGGERS.formConfirmation,
    subject: "Thanks for your answer",
    spec: formConfirmationEmailSpec,
    category: "transactional",
  },
] as const;
