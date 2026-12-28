import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailureError } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  sendCommsTestEmail: vi.fn(),
}));

vi.mock("../../auth/integrations-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/integrations-settings")>();
  return { ...actual, sendCommsTestEmail: mocks.sendCommsTestEmail };
});

import { integrationsActions } from "./integrations";

const COMMS = ADMIN_STATE.integrations.comms;

function harness(loaded: Record<string, unknown> | null = null) {
  const state: Record<string, unknown> = {
    [COMMS.loaded]: loaded,
    [COMMS.testSending]: false,
    [COMMS.testResult]: null,
  };
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

beforeEach(() => {
  mocks.sendCommsTestEmail.mockReset();
});

describe("sendCommsTestEmail action (UX-INT-03)", () => {
  it("trims the recipient and records the server's last-verified state only on success", async () => {
    const loaded = {
      emailProvider: "resend",
      hasOrgKey: true,
      fromEmail: "noreply@example.com",
      loadedAt: 7,
    };
    const result = {
      status: "sent",
      provider: "resend",
      messageId: "msg-1",
      lastVerifiedAt: "2026-12-27T12:00:00.000Z",
      lastVerifiedResult: "sent",
    };
    mocks.sendCommsTestEmail.mockResolvedValueOnce(result);
    const { state, setState } = harness(loaded);

    await integrationsActions.sendCommsTestEmail(
      { recipient: "  owner@example.com ", subject: " Subject ", body: " Body " },
      setState,
      state,
    );

    expect(mocks.sendCommsTestEmail).toHaveBeenCalledWith({
      recipient: "owner@example.com",
      subject: "Subject",
      body: "Body",
    });
    expect(state[COMMS.testSending]).toBe(false);
    expect(state[COMMS.testResult]).toEqual(result);
    expect(state[COMMS.loaded]).toEqual({
      ...loaded,
      lastVerifiedAt: "2026-12-27T12:00:00.000Z",
      lastVerifiedResult: "sent",
      verificationState: "verified",
    });
  });

  it("does not set last verified after a provider failure", async () => {
    const loaded = { emailProvider: "resend", hasOrgKey: false, loadedAt: 7 };
    mocks.sendCommsTestEmail.mockResolvedValueOnce({
      status: "failed",
      provider: "resend",
      error: "The provider rejected the test email.",
    });
    const { state, setState } = harness(loaded);

    await integrationsActions.sendCommsTestEmail(
      { recipient: "owner@example.com", subject: "Subject", body: "Body" },
      setState,
      state,
    );

    expect(state[COMMS.testResult]).toMatchObject({
      status: "failed",
      error: "The provider rejected the test email.",
    });
    expect(state[COMMS.loaded]).toEqual(loaded);
    expect((state[COMMS.loaded] as Record<string, unknown>).lastVerifiedAt).toBeUndefined();
    expect(state[COMMS.testSending]).toBe(false);
  });

  it("reports a transport failure truthfully and clears the pending flag", async () => {
    mocks.sendCommsTestEmail.mockRejectedValueOnce(new Error("network down"));
    const { state, setState } = harness({ emailProvider: "resend", hasOrgKey: true });

    await integrationsActions.sendCommsTestEmail(
      { recipient: "owner@example.com", subject: "Subject", body: "Body" },
      setState,
      state,
    );

    expect(state[COMMS.testResult]).toEqual({ status: "unconfirmed", reason: "transport" });
    expect(state[COMMS.testSending]).toBe(false);
  });

  it("maps a 4xx API rejection to failed/request_rejected instead of unconfirmed", async () => {
    mocks.sendCommsTestEmail.mockRejectedValueOnce(
      new ApiFailureError("Invalid recipient", "VALIDATION_ERROR", 400),
    );
    const { state, setState } = harness({ emailProvider: "resend", hasOrgKey: true });

    await integrationsActions.sendCommsTestEmail(
      { recipient: "owner@example.com", subject: "Subject", body: "Body" },
      setState,
      state,
    );

    expect(state[COMMS.testResult]).toEqual({ status: "failed", reason: "request_rejected" });
    expect(state[COMMS.testSending]).toBe(false);
  });

  it("keeps a 5xx API failure unconfirmed rather than claiming the test request failed", async () => {
    mocks.sendCommsTestEmail.mockRejectedValueOnce(
      new ApiFailureError("origin error", "INTERNAL_ERROR", 503),
    );
    const { state, setState } = harness({ emailProvider: "resend", hasOrgKey: true });

    await integrationsActions.sendCommsTestEmail(
      { recipient: "owner@example.com", subject: "Subject", body: "Body" },
      setState,
      state,
    );

    expect(state[COMMS.testResult]).toEqual({ status: "unconfirmed", reason: "transport" });
    expect(state[COMMS.testSending]).toBe(false);
  });

  it("refuses an empty recipient before reaching the network", async () => {
    const { state, setState } = harness();

    await integrationsActions.sendCommsTestEmail(
      { recipient: "  ", subject: "Subject", body: "Body" },
      setState,
      state,
    );

    expect(mocks.sendCommsTestEmail).not.toHaveBeenCalled();
    expect(state[COMMS.testResult]).toEqual({
      status: "failed",
      reason: "recipient_required",
    });
  });
});
