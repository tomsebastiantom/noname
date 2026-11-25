import { describe, expect, it, vi } from "vitest";
import { renderUnsubscribePage, unsubscribeByToken } from "./unsubscribe";
import { signUnsubscribeToken } from "./unsubscribe-token";

function fakeStorage(contact: { id: string; orgId: string; email: string | null } | null) {
  const appendConsent = vi.fn(async () => undefined);
  const recordContactEvent = vi.fn(async () => undefined);
  const addSuppression = vi.fn(async () => true);
  const storage = {
    findContactById: vi.fn(async (orgId: string, id: string) =>
      contact && contact.orgId === orgId && contact.id === id ? contact : null,
    ),
    appendConsent,
    recordContactEvent,
    addSuppression,
  };
  return { storage, appendConsent, recordContactEvent, addSuppression };
}

const contact = { id: "c1", orgId: "org-1", email: "jane@example.com" };

describe("one-click unsubscribe", () => {
  it("withdraws marketing consent and records it", async () => {
    const { storage, appendConsent, recordContactEvent } = fakeStorage(contact);
    const token = signUnsubscribeToken({ orgId: "org-1", contactId: "c1" });

    const result = await unsubscribeByToken(storage as never, token);

    expect(result).toEqual({ outcome: "done", email: "jane@example.com" });
    expect(appendConsent).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        contactId: "c1",
        purpose: "marketing",
        state: "withdrawn",
        source: "email-unsubscribe",
      }),
    );
    expect(recordContactEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "consent_withdrawn" }),
    );
  });

  it("does not suppress the address — a marketing opt-out must not stop receipts", async () => {
    const { storage, addSuppression } = fakeStorage(contact);
    const token = signUnsubscribeToken({ orgId: "org-1", contactId: "c1" });

    await unsubscribeByToken(storage as never, token);

    expect(addSuppression).not.toHaveBeenCalled();
  });

  it("reports an invalid token without writing anything", async () => {
    const { storage, appendConsent } = fakeStorage(contact);
    const result = await unsubscribeByToken(storage as never, "garbage");

    expect(result.outcome).toBe("invalid");
    expect(appendConsent).not.toHaveBeenCalled();
  });

  it("reports an unknown contact — a valid token for a deleted person", async () => {
    const { storage, appendConsent } = fakeStorage(null);
    const token = signUnsubscribeToken({ orgId: "org-1", contactId: "c1" });

    const result = await unsubscribeByToken(storage as never, token);

    expect(result.outcome).toBe("unknown");
    expect(appendConsent).not.toHaveBeenCalled();
  });
});

describe("unsubscribe page", () => {
  it("asks with a POST form, so a link prefetch cannot unsubscribe anyone", () => {
    const html = renderUnsubscribePage({ outcome: "confirm", token: "abc.def" });
    expect(html).toContain('method="post"');
    expect(html).toContain("/api/notifications/unsubscribe/abc.def");
    expect(html).toContain("Order and account emails are unaffected");
  });

  it("says what happened, and escapes the address", () => {
    const html = renderUnsubscribePage({
      outcome: "done",
      token: "abc.def",
      email: "<script>alert(1)</script>@example.com",
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("You're unsubscribed");
  });
});
