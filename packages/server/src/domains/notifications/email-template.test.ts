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

  it("normalises legacy whitespace-wrapped template keys for parsing and live fallback lookup", async () => {
    const parsed = parseNotificationEmailEntry({
      template_key: "\twelcome\n",
      subject: "Welcome",
      spec: agentTaskCompleteEmailSpec,
    });
    expect(parsed?.templateKey).toBe("welcome");

    const legacyRow = {
      id: "legacy-welcome",
      environment: "live",
      status: "published",
      type: "notification_email",
      data: {
        template_key: "\twelcome\u00a0",
        subject: "Welcome",
        spec: agentTaskCompleteEmailSpec,
        category: "transactional",
      },
    };
    const content = {
      findById: async () => null,
      listEntriesPage: async () => ({ items: [legacyRow], nextCursor: null }),
      resolve: async () => legacyRow.data,
    } as never;

    const loaded = await loadPublishedNotificationEmail(content, "org-1", "welcome");
    expect(loaded).toMatchObject({ templateKey: "welcome", subject: "Welcome" });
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
      listEntriesPage: async () => ({
        items: [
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
        nextCursor: null,
      }),
      resolve: async (_orgId: string, _type: string, id: string) =>
        id === "live-row" ? liveData : null,
    } as never;

    const loaded = await loadPublishedNotificationEmail(content, "org-1", "welcome");

    expect(loaded).toMatchObject({ templateKey: "welcome", subject: "Welcome" });
  });

  it("does not resolve a preview clone by its UUID for a live send", async () => {
    const liveData = {
      template_key: "welcome",
      subject: "Live welcome",
      spec: agentTaskCompleteEmailSpec,
      category: "transactional",
    };
    const previewId = "00000000-0000-4000-8000-000000000001";
    const content = {
      findById: async () => ({
        id: previewId,
        environment: "preview",
        status: "published",
        type: "notification_email",
        data: { ...liveData, subject: "Preview copy" },
      }),
      listEntriesPage: async () => ({
        items: [
          {
            id: "live-row",
            environment: "live",
            status: "published",
            type: "notification_email",
            data: liveData,
          },
        ],
        nextCursor: null,
      }),
      resolve: async (_orgId: string, _type: string, id: string) =>
        id === "live-row" ? liveData : null,
    } as never;

    const loaded = await loadPublishedNotificationEmail(content, "org-1", previewId);

    // A preview row id is not a live template id: it must not resolve, and the key fallback cannot
    // match a UUID against template_key either.
    expect(loaded).toBeNull();
  });

  it("pages every live template when welcome is beyond the first 200 rows", async () => {
    const liveData = {
      template_key: "welcome",
      subject: "Welcome",
      spec: agentTaskCompleteEmailSpec,
      category: "transactional",
    };
    const rows = Array.from({ length: 205 }, (_, index) => ({
      id: `other-${index}`,
      environment: "live",
      status: "published",
      type: "notification_email",
      data: { ...liveData, template_key: `other-${index}` },
    }));
    rows.push({
      id: "welcome-late",
      environment: "live",
      status: "published",
      type: "notification_email",
      data: liveData,
    });
    const cursors: Array<string | null> = [];
    const content = {
      findById: async () => null,
      findByType: async () => {
        // The old fallback was unordered; the loader must not use it any more.
        throw new Error("loader used the unordered findByType fallback");
      },
      listEntriesPage: async (
        _orgId: string,
        _type: string,
        page: { limit: number; cursor: string | null },
      ) => {
        cursors.push(page.cursor);
        const start = page.cursor ? Number(page.cursor.replace("cursor-", "")) : 0;
        const items = rows.slice(start, start + page.limit);
        const end = start + items.length;
        return { items, nextCursor: end < rows.length ? `cursor-${end}` : null };
      },
      resolve: async (_orgId: string, _type: string, id: string) =>
        id === "welcome-late" ? liveData : null,
    } as never;

    const loaded = await loadPublishedNotificationEmail(content, "org-1", "welcome");

    expect(loaded).toMatchObject({ templateKey: "welcome", subject: "Welcome" });
    expect(cursors).toEqual([null, "cursor-200"]);
  });
});
