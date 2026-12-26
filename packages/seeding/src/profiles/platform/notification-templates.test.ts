import {
  agentReviewRequestedEmailSpec,
  NOTIFICATION_TRIGGERS,
} from "@noname/fixtures/notifications";
import {
  notificationEmailContentType,
  welcomeNotificationTemplate,
} from "@noname/notification-defaults";
import { describe, expect, it } from "vitest";
import { notificationEmailTemplateSeeds } from "./notification-email-templates";

/**
 * AR-AA-NOTIFY: the review-request template is seeded for the shared trigger, is operational
 * (so the preference category gate applies), carries the email variables the hook fills, and
 * stores its in-app copy in the same entry. The content type must declare the optional `channels`
 * field or the API would drop the in-app title/body/deep link.
 */
describe("agent review notification seeds", () => {
  it("declares the optional per-channel content field on notification_email", () => {
    const channels = notificationEmailContentType.fields.find((field) => field.key === "channels");
    expect(channels).toMatchObject({
      key: "channels",
      type: "json",
      required: false,
      isLocalizable: false,
    });
  });

  it("seeds an operational template for the shared trigger with in-app copy", () => {
    const seed = notificationEmailTemplateSeeds.find(
      (template) => template.template_key === NOTIFICATION_TRIGGERS.agentReviewRequested,
    );
    if (!seed) throw new Error("the agent review-request template seed is missing");
    expect(seed.template_key).toBe("agent-review-requested");
    expect(seed.subject).toBe("Drafts ready for review");
    expect(seed.category).toBe("operational");
    expect(seed.spec).toBe(agentReviewRequestedEmailSpec);

    const channels = (
      seed as { channels?: { in_app?: { title?: string; body?: string; deepLink?: string } } }
    ).channels;
    expect(channels?.in_app).toEqual({
      title: "Drafts ready for review",
      body: "{{requester}} requested a review of {{draftCount}} draft(s) for {{runTitle}} ({{draftKinds}}). {{note}}",
      deepLink: "/admin/settings/agents/review",
    });
  });

  it("carries every review-request variable in the email spec", () => {
    expect(NOTIFICATION_TRIGGERS.agentReviewRequested).toBe("agent-review-requested");
    const spec = JSON.stringify(agentReviewRequestedEmailSpec);
    for (const variable of ["name", "requester", "runTitle", "draftCount", "draftKinds", "note"]) {
      expect(spec).toContain(`/${variable}`);
    }
  });
});

describe("notification defaults shared with tenant provisioning", () => {
  it("seeds the same welcome template the server provisions for a fresh tenant", () => {
    const welcome = notificationEmailTemplateSeeds.find(
      (template) => template.template_key === welcomeNotificationTemplate.template_key,
    );
    expect(welcome).toEqual(welcomeNotificationTemplate);
    // The demo seed still publishes all five templates; only the welcome definition moved to the
    // runtime defaults package.
    expect(notificationEmailTemplateSeeds.map((template) => template.template_key).sort()).toEqual(
      [
        "agent-review-requested",
        "agent-task-complete",
        "form-confirmation",
        "form-submitted",
        "welcome",
      ].sort(),
    );
  });
});
