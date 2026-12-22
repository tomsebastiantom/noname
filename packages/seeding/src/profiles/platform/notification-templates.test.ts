import { readFileSync } from "node:fs";
import {
  agentReviewRequestedEmailSpec,
  NOTIFICATION_TRIGGERS,
} from "@noname/fixtures/notifications";
import { describe, expect, it } from "vitest";
import { notificationEmailContentType } from "./demo-content-types";

/**
 * AR-AA-NOTIFY: the review-request template is seeded for the shared trigger, carries the email
 * variables the hook fills, and stores its in-app copy in the same entry. The content type must
 * declare the optional `channels` field or the API would drop the in-app title/body/deep link.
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
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    expect(source).toMatch(/template_key: NOTIFICATION_TRIGGERS\.agentReviewRequested/);
    expect(source).toMatch(/spec: agentReviewRequestedEmailSpec/);
    expect(source).toContain("agentReviewRequestedEmailSpec");
    expect(source).toContain('deepLink: "/admin/settings/agents/review"');
    expect(source).toContain("{{requester}} requested a review of {{draftCount}} draft(s)");
    expect(source).toContain("({{draftKinds}})");
    expect(source).toContain("{{note}}");
  });

  it("carries every review-request variable in the email spec", () => {
    expect(NOTIFICATION_TRIGGERS.agentReviewRequested).toBe("agent-review-requested");
    const spec = JSON.stringify(agentReviewRequestedEmailSpec);
    for (const variable of ["name", "requester", "runTitle", "draftCount", "draftKinds", "note"]) {
      expect(spec).toContain(`/${variable}`);
    }
  });
});
