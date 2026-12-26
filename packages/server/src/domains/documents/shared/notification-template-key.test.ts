import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { ConflictError } from "../../../kernel/errors/domain-error";
import { documents } from "../schema";
import {
  isNotificationTemplateKeyConflict,
  NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX,
  NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON,
  normalizeNotificationTemplateKey,
  notificationTemplateKeyConflict,
  throwIfNotificationTemplateKeyConflict,
} from "./notification-template-key";

describe("notification template key uniqueness contract", () => {
  it("declares the partial unique index on normalised live template keys", () => {
    const indexes = getTableConfig(documents).indexes;
    const index = indexes.find(
      (entry) => entry.config.name === NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX,
    );

    expect(index).toBeDefined();
    expect(index?.config.unique).toBe(true);
  });

  it("normalises a key the same way as the index (trim + lower)", () => {
    expect(normalizeNotificationTemplateKey(" Welcome ")).toBe("welcome");
    expect(normalizeNotificationTemplateKey("AGENT_INVITE")).toBe("agent_invite");
    expect(normalizeNotificationTemplateKey(null)).toBe("");
    expect(normalizeNotificationTemplateKey(undefined)).toBe("");
    // Postgres btrim(text) trims ASCII spaces only; tabs are part of the key.
    expect(normalizeNotificationTemplateKey("\twelcome")).toBe("\twelcome");
  });

  it("recognises the typed conflict and the raw 23505 for this index, and nothing else", () => {
    const typed = notificationTemplateKeyConflict("org-1", { type: "notification_email" });
    expect(isNotificationTemplateKeyConflict(typed)).toBe(true);
    expect(
      isNotificationTemplateKeyConflict({
        cause: { code: "23505", constraint: NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX },
      }),
    ).toBe(true);
    expect(
      isNotificationTemplateKeyConflict({
        code: "CONFLICT",
        details: { reason: NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON },
      }),
    ).toBe(true);
    expect(
      isNotificationTemplateKeyConflict({
        cause: { code: "23505", constraint: "documents_tenant_type_key" },
      }),
    ).toBe(false);
    expect(
      isNotificationTemplateKeyConflict({
        code: "CONFLICT",
        details: { reason: "some_other_constraint" },
      }),
    ).toBe(false);
    expect(isNotificationTemplateKeyConflict(new Error("connection refused"))).toBe(false);
  });

  it("translates the index 23505 into a typed CONFLICT and rethrows every other error unchanged", () => {
    let translated: unknown;
    try {
      throwIfNotificationTemplateKeyConflict(
        { cause: { code: "23505", constraint: NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX } },
        "org-1",
        { type: "notification_email", documentId: "doc-1" },
      );
    } catch (error) {
      translated = error;
    }

    expect(translated).toBeInstanceOf(ConflictError);
    expect(translated).toMatchObject({
      code: "CONFLICT",
      httpStatus: 409,
      details: {
        reason: NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON,
        orgId: "org-1",
        type: "notification_email",
        documentId: "doc-1",
      },
    });

    const other = new Error("boom");
    expect(() => throwIfNotificationTemplateKeyConflict(other, "org-1")).toThrow(other);
  });
});
