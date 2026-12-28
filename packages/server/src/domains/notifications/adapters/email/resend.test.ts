import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommsCredentials } from "../../../secrets/ports";
import { ProviderSendError } from "../../../../kernel/errors/provider-send-error";
import { createResendEmailSender } from "./resend";

const credentials: CommsCredentials = {
  provider: "resend",
  apiKey: "re_test",
  fromEmail: "noreply@example.com",
};

const input = {
  to: "jane@example.com",
  subject: "Hello",
  html: "<p>Hi</p>",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resend adapter error typing", () => {
  it("throws a ProviderSendError carrying the status when the provider rejects", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 503,
        text: async () => "upstream unavailable",
      })),
    );

    const error = await createResendEmailSender()
      .send(credentials, input)
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ProviderSendError);
    expect(error).toMatchObject({ provider: "resend", status: 503 });
    expect((error as ProviderSendError).retryable).toBe(true);
  });

  it("treats a transport failure as status null (retryable elsewhere)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    const error = await createResendEmailSender()
      .send(credentials, input)
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ProviderSendError);
    expect(error).toMatchObject({ status: null });
    expect((error as ProviderSendError).retryable).toBe(true);
  });

  it("does not retry a 422", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 422,
        text: async () => "invalid to",
      })),
    );

    const error = await createResendEmailSender()
      .send(credentials, input)
      .catch((err: unknown) => err);

    expect((error as ProviderSendError).retryable).toBe(false);
  });

  it("returns the provider message id on success", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ id: "msg-1" }),
      })),
    );

    await expect(createResendEmailSender().send(credentials, input)).resolves.toEqual({
      provider: "resend",
      messageId: "msg-1",
    });
  });
});
