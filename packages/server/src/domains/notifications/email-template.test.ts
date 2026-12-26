import { plainTextToRichTextDocument, serializeRichTextFieldValue } from "@noname/documents";
import {
  agentReviewRequestedEmailSpec,
  agentTaskCompleteEmailSpec,
} from "@noname/fixtures/notifications";
import { describe, expect, it } from "vitest";
import {
  loadPublishedNotificationEmail,
  parseNotificationEmailEntry,
  renderNotificationEmail,
} from "./email-template";

describe("notification email template", () => {
  it("parseNotificationEmailEntry requires template_key, subject, and spec", () => {
    expect(
      parseNotificationEmailEntry({
        template_key: "agent-task-complete",
        subject: "Done",
        spec: agentTaskCompleteEmailSpec,
        category: "operational",
      }),
    ).toMatchObject({
      templateKey: "agent-task-complete",
      subject: "Done",
      category: "operational",
    });

    expect(
      parseNotificationEmailEntry({
        template_key: "agent-task-complete",
        subject: "Done",
        spec: agentTaskCompleteEmailSpec,
        category: "agent",
      }),
    ).toMatchObject({
      category: "operational",
    });

    expect(
      parseNotificationEmailEntry({ template_key: "bad key", subject: "x", spec: {} }),
    ).toBeNull();
  });

  it("renderNotificationEmail uses json-render react-email with $state", async () => {
    const parsed = parseNotificationEmailEntry({
      template_key: "agent-task-complete",
      subject: "Agent task complete",
      spec: agentTaskCompleteEmailSpec,
      category: "operational",
    });
    expect(parsed).not.toBeNull();

    const rendered = await renderNotificationEmail(parsed!, {
      name: "Alex",
      taskName: "Summarize inbox",
      summary: "Done.",
    });

    expect(rendered.subject).toBe("Agent task complete");
    expect(rendered.html).toContain("Alex");
    expect(rendered.html).toContain("Summarize inbox");
    expect(rendered.html).toContain("Done.");
  });

  it("enriches rich text variables with _html and _text suffixes", async () => {
    const parsed = parseNotificationEmailEntry({
      template_key: "agent-task-complete",
      subject: "Rich body",
      spec: {
        root: "body",
        elements: {
          body: {
            type: "Text",
            props: { text: { $state: "/body_html" } },
          },
        },
      },
      category: "operational",
    });
    expect(parsed).not.toBeNull();

    const body = serializeRichTextFieldValue(
      plainTextToRichTextDocument("Hello **world**".replace("**world**", "world")),
    );
    const rendered = await renderNotificationEmail(parsed!, { body });
    expect(rendered.html).toContain("Hello world");
    expect(rendered.text).toContain("Hello world");
  });

  it("renders the review-request template and keeps its in-app copy", async () => {
    const parsed = parseNotificationEmailEntry({
      template_key: "agent-review-requested",
      subject: "Drafts ready for review",
      spec: agentReviewRequestedEmailSpec,
      category: "operational",
      channels: {
        in_app: {
          title: "Drafts ready for review",
          body: "{{requester}} requested a review of {{draftCount}} draft(s) for {{runTitle}}.",
          deepLink: "/admin/settings/agents/review",
        },
      },
    });
    expect(parsed).not.toBeNull();
    expect(parsed).toMatchObject({
      templateKey: "agent-review-requested",
      category: "operational",
    });
    expect(parsed?.channels?.in_app).toEqual({
      title: "Drafts ready for review",
      body: "{{requester}} requested a review of {{draftCount}} draft(s) for {{runTitle}}.",
      deepLink: "/admin/settings/agents/review",
    });

    const rendered = await renderNotificationEmail(parsed!, {
      name: "Alex",
      requester: "Ada",
      runTitle: "Build a landing page",
      prompt: "Build a landing page",
      draftCount: "2",
      draftKinds: "layout, content",
      note: "please review",
    });
    expect(rendered.subject).toBe("Drafts ready for review");
    expect(rendered.html).toContain("Alex");
    expect(rendered.html).toContain("Ada");
    expect(rendered.html).toContain("Build a landing page");
    expect(rendered.html).toContain("2 draft(s)");
    expect(rendered.html).toContain("layout, content");
    expect(rendered.html).toContain("please review");
  });

  it("ignores a preview clone when resolving the live welcome template", async () => {
    const liveData = {
      template_key: "welcome",
      subject: "Welcome",
      spec: agentTaskCompleteEmailSpec,
      category: "transactional",
    };
    const content = {
      findById: async () => null,
      findByType: async () => [
        {
          id: "preview-row",
          environment: "preview",
          status: "published",
          type: "notification_email",
          data: { ...liveData, subject: "Preview copy" },
        },
        {
          id: "live-row",
          environment: "live",
          status: "published",
          type: "notification_email",
          data: liveData,
        },
      ],
      resolve: async (_orgId: string, _type: string, id: string) =>
        id === "live-row" ? liveData : null,
    } as never;

    const loaded = await loadPublishedNotificationEmail(content, "org-1", "welcome");

    expect(loaded).toMatchObject({ templateKey: "welcome", subject: "Welcome" });
  });
});
