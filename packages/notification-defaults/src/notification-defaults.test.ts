import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_EMAIL_CONTENT_TYPE,
  notificationEmailContentType,
  WELCOME_NOTIFICATION_TEMPLATE_KEY,
  welcomeEmailSpec,
  welcomeNotificationTemplate,
} from "./index";

describe("notification defaults", () => {
  it("publishes the shared notification_email content type with the optional channels field", () => {
    expect(NOTIFICATION_EMAIL_CONTENT_TYPE).toBe("notification_email");
    expect(notificationEmailContentType.fields.map((field) => field.key)).toEqual([
      "template_key",
      "subject",
      "spec",
      "category",
      "channels",
    ]);
    expect(notificationEmailContentType.fields.find((field) => field.key === "channels")).toEqual({
      key: "channels",
      type: "json",
      required: false,
      isLocalizable: false,
      label: "Per-channel content (in-app, push and SMS copy and deep links)",
    });
  });

  it("defines the welcome template as transactional data with the shared email spec", () => {
    expect(welcomeNotificationTemplate).toEqual({
      template_key: WELCOME_NOTIFICATION_TEMPLATE_KEY,
      subject: "Welcome",
      spec: welcomeEmailSpec,
      category: "transactional",
    });
    expect(welcomeNotificationTemplate.template_key).toBe("welcome");
    expect(welcomeNotificationTemplate.spec.elements.greeting.props).toEqual({
      text: { $state: "/name", $fallback: "there" },
    });
  });

  it("uses the standard email frame", () => {
    expect(Object.keys(welcomeEmailSpec.elements).slice(0, 5)).toEqual([
      "html",
      "head",
      "preview",
      "body",
      "container",
    ]);
  });
});
