import { describe, expect, it, vi } from "vitest";
import { createConsentOperations } from "./consent-operations";

/**
 * SRV-CM-05: the consent operations lived in the 27-method notifications service, beside the send pipeline, so a change to
 * sending was reviewed against consent code. They answer questions about a **contact**, and they now stand alone — which
 * also means they can be tested without the send path.
 */
function storage(overrides: Record<string, unknown> = {}) {
  return {
    findContactById: vi.fn(async () => ({ id: "contact-1", address: "a@example.test" })),
    appendConsent: vi.fn(async () => undefined),
    recordContactEvent: vi.fn(async () => undefined),
    softDeleteContact: vi.fn(async () => undefined),
    countContactEvents: vi.fn(async () => [
      { reason: "suppressed", count: 2 },
      { reason: "no_consent", count: 5 },
    ]),
    ...overrides,
  };
}

const gateMode = async () => "observe" as const;

describe("consent operations", () => {
  it("explains the gate's own answer", async () => {
    const gate = vi.fn(async () => ({ ok: false, reason: "suppressed" }));
    const ops = createConsentOperations({
      storage: storage() as never,
      gate: gate as never,
      gateMode,
    });

    const answer = await ops.explain("org-1", "contact-1", {
      channel: "email",
      purpose: "marketing",
    });

    expect(answer).toEqual({
      ok: false,
      reason: "suppressed",
      channel: "email",
      purpose: "marketing",
    });
    expect(gate).toHaveBeenCalledWith("org-1", {
      channel: "email",
      purpose: "marketing",
      contactId: "contact-1",
    });
  });

  it("allows everything when no gate is configured", async () => {
    const ops = createConsentOperations({ storage: storage() as never, gateMode });

    const answer = await ops.explain("org-1", "contact-1", {
      channel: "email",
      purpose: "marketing",
    });

    expect(answer.ok).toBe(true);
    expect(answer.reason).toBeNull();
  });

  it("appends a withdrawal instead of overwriting consent", async () => {
    const store = storage();
    const ops = createConsentOperations({ storage: store as never, gateMode });

    await ops.withdrawMarketingConsent("org-1", "contact-1");

    expect(store.appendConsent).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "marketing", state: "withdrawn", source: "operator" }),
    );
    expect(store.recordContactEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "consent_withdrawn" }),
    );
  });

  it("refuses to touch a contact the org does not have", async () => {
    const store = storage({ findContactById: vi.fn(async () => null) });
    const ops = createConsentOperations({ storage: store as never, gateMode });

    await expect(ops.withdrawMarketingConsent("org-1", "ghost")).rejects.toThrow();
    await expect(ops.deleteContact("org-1", "ghost")).rejects.toThrow();
    expect(store.appendConsent).not.toHaveBeenCalled();
  });

  it("reports what enforce would have blocked, most frequent first", async () => {
    const ops = createConsentOperations({ storage: storage() as never, gateMode });

    const report = await ops.observeReport("org-1");

    expect(report.mode).toBe("observe");
    expect(report.wouldSkip.map((entry) => entry.reason)).toEqual(["no_consent", "suppressed"]);
  });
});
