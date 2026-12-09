import { apiErrorSchema, apiSuccessSchema } from "@noname/contracts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import { rateLimited, slugTaken } from "../errors";
import type { SignupService } from "../service";
import { createSignupRoutes, pendingEmailBody } from "./api";

/**
 * The public signup surface as HTTP: envelope, constant body, coded failures.
 *
 * The service is stubbed because the flow's decisions are tested where they live (`service.test.ts`, and the
 * database in `flow.integration.test.ts`). What is only provable here is the wire: that `POST /api/signup`
 * answers a body with **exactly one field**, that every success goes through the `{ data }` envelope and parses
 * against the contract, and that a coded refusal reaches the caller as `{ error, code }` rather than a 500.
 */
function stub(overrides: Partial<SignupService> = {}): SignupService {
  return {
    request: vi.fn(async () => ({ status: "pending_email" as const })),
    verify: vi.fn(async () => ({
      status: "provisioning" as const,
      slug: "acme",
      statusToken: "status-token-1234567890",
      loginUrl: "https://acme.example.test/login",
    })),
    status: vi.fn(async () => ({
      status: "provisioning" as const,
      slug: "acme",
      steps: [{ name: "directory" as const, status: "done" as const }],
      loginUrl: "https://acme.example.test/login",
      failure: null,
    })),
    retry: vi.fn(async () => ({
      status: "provisioning" as const,
      slug: "acme",
      statusToken: "status-token-1234567890",
      loginUrl: "https://acme.example.test/login",
    })),
    slugAvailability: vi.fn(async () => ({ slug: "acme", available: true, reason: null })),
    ...overrides,
  } as SignupService;
}

function appWith(service: SignupService): Hono {
  const app = new Hono();
  app.onError((err, c) => {
    const handled = handleDomainError(err, c);
    return handled ?? c.json({ error: "Internal server error", code: "INTERNAL_ERROR" }, 500);
  });
  app.route("/api/signup", createSignupRoutes(service));
  return app;
}

const body = async (response: Response) => (await response.json()) as Record<string, unknown>;

describe("POST /api/signup", () => {
  it("answers a one-field body that carries nothing about the email", async () => {
    const app = appWith(stub());
    const response = await app.request("/api/signup", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
      body: JSON.stringify({ email: "a@b.test", slug: "acme" }),
    });

    expect(response.status).toBe(202);
    const payload = await body(response);
    // The envelope, then the constant data — one field, so there is nothing to compare between two emails.
    expect(apiSuccessSchema.parse(payload)).toBeTruthy();
    expect(payload.data).toEqual({ status: "pending_email" });
    expect(JSON.stringify(payload)).not.toContain("a@b.test");
  });

  it("rejects a malformed body with a code, not a 500", async () => {
    const app = appWith(stub());
    const response = await app.request("/api/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "not-an-email", slug: "acme" }),
    });
    expect(response.status).toBe(400);
    expect(await body(response)).toMatchObject({ code: "SIGNUP_INVALID_REQUEST" });
  });

  it("passes the caller's address to the limiter source, not a constant", async () => {
    const service = stub();
    const app = appWith(service);
    await app.request("/api/signup", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.4, 10.0.0.1" },
      body: JSON.stringify({ email: "a@b.test", slug: "acme" }),
    });
    expect(service.request).toHaveBeenCalledWith({
      email: "a@b.test",
      slug: "acme",
      // First hop only: the edge appends, so the leftmost entry is the client and the rest is our own chain.
      ip: "198.51.100.4",
    });
  });

  it("surfaces a rate limit as the error envelope with a retry hint", async () => {
    const app = appWith(
      stub({
        request: vi.fn(async () => {
          throw rateLimited(42);
        }),
      }),
    );
    const response = await app.request("/api/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "a@b.test", slug: "acme" }),
    });
    expect(response.status).toBe(429);
    const payload = await body(response);
    expect(apiErrorSchema.parse(payload)).toMatchObject({ code: "SIGNUP_RATE_LIMITED" });
    expect((payload.details as Record<string, unknown>).retryAfterSeconds).toBe(42);
  });
});

describe("POST /api/signup/verify", () => {
  it("answers the contract's verify result", async () => {
    const app = appWith(stub());
    const response = await app.request("/api/signup/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "a-verification-token" }),
    });
    expect(response.status).toBe(200);
    const payload = await body(response);
    expect(apiSuccessSchema.parse(payload)).toBeTruthy();
    expect(payload.data).toMatchObject({ status: "provisioning", slug: "acme" });
  });

  it("refuses a taken slug with its own code so the form can suggest another", async () => {
    const app = appWith(
      stub({
        verify: vi.fn(async () => {
          throw slugTaken("acme");
        }),
      }),
    );
    const response = await app.request("/api/signup/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "a-verification-token" }),
    });
    expect(response.status).toBe(409);
    expect(await body(response)).toMatchObject({ code: "SIGNUP_SLUG_TAKEN" });
  });
});

describe("GET /api/signup/status and /api/signup/slug", () => {
  it("requires a token and answers the contract's status shape", async () => {
    const app = appWith(stub());
    expect((await app.request("/api/signup/status")).status).toBe(400);

    const response = await app.request("/api/signup/status?token=status-token-1234567890");
    expect(response.status).toBe(200);
    const payload = await body(response);
    expect(apiSuccessSchema.parse(payload)).toBeTruthy();
    expect(payload.data).toMatchObject({ status: "provisioning", failure: null });
  });

  it("answers slug availability as a boolean plus a reason", async () => {
    const app = appWith(stub());
    const response = await app.request("/api/signup/slug?slug=acme");
    expect(response.status).toBe(200);
    expect((await body(response)).data).toEqual({ slug: "acme", available: true, reason: null });
  });
});

describe("the constant body", () => {
  it("is exactly one field — the property that makes the endpoint safe to publish", () => {
    expect(Object.keys(pendingEmailBody())).toEqual(["status"]);
    expect(pendingEmailBody()).toEqual({ status: "pending_email" });
  });
});
