import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NOTIFICATION_TRIGGERS } from "./triggers";

/**
 * FIX-02: the fixture docs said `form.submitted` while the seeder stored `form-submitted` (and the forms fan-out
 * calls the hyphenated key). One constant is now the spelling; the seeder imports it, and no dotted variant is
 * left in the fixture comments.
 */
describe("notification trigger constants", () => {
  it("uses hyphenated keys, matching what the runtime emits", () => {
    expect(NOTIFICATION_TRIGGERS.formSubmitted).toBe("form-submitted");
    expect(NOTIFICATION_TRIGGERS.formConfirmation).toBe("form-confirmation");
    expect(NOTIFICATION_TRIGGERS.agentReviewRequested).toBe("agent-review-requested");
    for (const key of Object.values(NOTIFICATION_TRIGGERS)) {
      expect(key).not.toContain(".");
    }
  });

  it("is the seeder's source for template and confirmation keys", () => {
    const templates = readFileSync(
      new URL(
        "../../../seeding/src/profiles/platform/notification-email-templates.ts",
        import.meta.url,
      ),
      "utf8",
    );
    const seeder = readFileSync(
      new URL("../../../seeding/src/profiles/platform/index.ts", import.meta.url),
      "utf8",
    );

    expect(templates).toMatch(/template_key: NOTIFICATION_TRIGGERS\.formSubmitted/);
    expect(templates).toMatch(/template_key: NOTIFICATION_TRIGGERS\.formConfirmation/);
    expect(seeder).toMatch(/confirmationTrigger: NOTIFICATION_TRIGGERS\.formConfirmation/);
    expect(templates).toMatch(/template_key: NOTIFICATION_TRIGGERS\.agentReviewRequested/);
  });

  it("leaves no dotted trigger name in the fixture comments", () => {
    const specs = readFileSync(new URL("./email-specs.ts", import.meta.url), "utf8");
    expect(specs).not.toMatch(/form\.submitted|form\.confirmation/);
  });
});
