import { describe, expect, it } from "vitest";
import {
  commsIntegrationSchema,
  commsTestEmailInputSchema,
  commsTestEmailResultSchema,
  integrationsRouteTable,
} from "./integrations";

describe("integrations comms contract (UX-INT-03)", () => {
  it("accepts the existing hasOrgKey shape without any verification fields", () => {
    const parsed = commsIntegrationSchema.parse({ emailProvider: "resend", hasOrgKey: true });

    expect(parsed).toEqual({ emailProvider: "resend", hasOrgKey: true });
    expect(parsed).not.toHaveProperty("lastVerifiedAt");
    expect(parsed).not.toHaveProperty("lastVerifiedResult");
  });

  it("carries the optional last-verified time and result", () => {
    expect(
      commsIntegrationSchema.parse({
        emailProvider: "postmark",
        hasOrgKey: false,
        lastVerifiedAt: "2026-12-27T12:00:00.000Z",
        lastVerifiedResult: "sent",
        verificationState: "verified",
      }),
    ).toMatchObject({
      lastVerifiedAt: "2026-12-27T12:00:00.000Z",
      lastVerifiedResult: "sent",
      verificationState: "verified",
    });
    expect(
      commsIntegrationSchema.safeParse({
        emailProvider: "postmark",
        hasOrgKey: false,
        lastVerifiedResult: "failed",
      }).success,
    ).toBe(false);
  });

  it("requires an explicit valid recipient, localized subject/body and trims all three", () => {
    expect(commsTestEmailInputSchema.safeParse({}).success).toBe(false);
    expect(commsTestEmailInputSchema.safeParse({ recipient: "   " }).success).toBe(false);
    expect(
      commsTestEmailInputSchema.safeParse({
        recipient: "not-an-email",
        subject: "Test",
        body: "Body",
      }).success,
    ).toBe(false);
    expect(
      commsTestEmailInputSchema.safeParse({
        recipient: "owner@example.com",
        subject: " ",
        body: "Body",
      }).success,
    ).toBe(false);
    expect(
      commsTestEmailInputSchema.parse({
        recipient: " owner@example.com ",
        subject: " Subject ",
        body: " Body ",
      }),
    ).toEqual({
      recipient: "owner@example.com",
      subject: "Subject",
      body: "Body",
    });
  });

  it("describes sent, queued and failed truthfully without a key field", () => {
    expect(commsTestEmailResultSchema.safeParse({ status: "sent" }).success).toBe(true);
    expect(commsTestEmailResultSchema.safeParse({ status: "queued" }).success).toBe(true);
    expect(
      commsTestEmailResultSchema.safeParse({ status: "failed", error: "Provider rejected it" })
        .success,
    ).toBe(true);
    expect(
      commsTestEmailResultSchema.safeParse({
        status: "unconfirmed",
        reason: "verification_not_saved",
      }).success,
    ).toBe(true);
    expect(
      commsTestEmailResultSchema.safeParse({
        status: "failed",
        reason: "not_a_real_reason",
      }).success,
    ).toBe(false);
    expect(commsTestEmailResultSchema.safeParse({ status: "other" }).success).toBe(false);
    expect(commsTestEmailResultSchema.shape).not.toHaveProperty("apiKey");
  });

  it("publishes a POST route descriptor with the result schema", () => {
    expect(integrationsRouteTable.testCommsEmail.method).toBe("POST");
    expect(integrationsRouteTable.testCommsEmail.path).toBe(
      "/api/integrations/:orgId/comms/test-email",
    );
    expect(
      integrationsRouteTable.testCommsEmail.response.safeParse({ status: "sent" }).success,
    ).toBe(true);
  });
});
