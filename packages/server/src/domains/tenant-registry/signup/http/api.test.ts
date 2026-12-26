import { apiErrorSchema, apiSuccessSchema } from "@noname/contracts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import { provisioningUnavailable, rateLimited, slugTaken } from "../errors";
import type { SignupService } from "../service";
import { callerAddress, createSignupRoutes, pendingEmailBody } from "./api";

/**
 * The public signup surface as HTTP: envelope, constant body, coded failures, and **the address the limiter keys
 * on**.
 *
 * The service is stubbed because the flow's decisions are tested where they live (`service.test.ts`, and the
 * database in `flow.integration.test.ts`). What is only provable here is the wire: that `POST /api/signup` answers a
 * body with exactly one field, that a coded refusal reaches the caller as `{ error, code }`, and that the caller's
 * address is read from the header the **edge** stamps.
 */
function stub(overrides: Partial<SignupService> = {}): SignupService {
  return {
    request: vi.fn(async () => ({ status: "pending_email" as const })),
    verify: vi.fn(async () => ({
      status: "provisioning" as const,
      slug: "acme",
      statusToken: "status-token-1234567890",
      loginUrl: "https://acme.example.test/login?redirect=%2Fadmin",
    })),
    status: vi.fn(async () => ({
      status: "provisioning" as const,
      slug: "acme",
      steps: [{ name: "directory" as const, status: "done" as const }],
      loginUrl: "https://acme.example.test/login?redirect=%2Fadmin",
      failure: null,
    })),
    retry: vi.fn(async () => ({
      status: "provisioning" as const,
      slug: "acme",
      statusToken: "status-token-1234567890",
      loginUrl: "https://acme.example.test/login?redirect=%2Fadmin",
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

describe("the caller's address", () => {
  /**
   * P0: the edge rebuilds headers and forwards neither `x-forwarded-for` nor `x-real-ip`; it writes the platform
   * source under `x-client-address`. Reading anything else first collapsed every caller into one bucket.
   */
  it("reads the header the edge stamps, even when the others are present", () => {
    const headers = new Headers({
      "x-client-address": "198.51.100.7",
      "x-forwarded-for": "203.0.113.1, 10.0.0.1",
      "x-real-ip": "203.0.113.2",
    });
    expect(callerAddress(headers)).toBe("198.51.100.7");
  });

  it("falls back to the dev headers only when the edge stamped nothing", () => {
    expect(callerAddress(new Headers({ "x-forwarded-for": "203.0.113.1, 10.0.0.1" }))).toBe(
      "203.0.113.1",
    );
    expect(callerAddress(new Headers({ "x-real-ip": "203.0.113.2" }))).toBe("203.0.113.2");
  });

  it('answers null — not the string "unknown" — when there is no address', () => {
    // "unknown" used to be a literal bucket key, which is what made one stranger's window the whole platform's.
    expect(callerAddress(new Headers())).toBeNull();
    expect(callerAddress(new Headers({ "x-client-address": "  " }))).toBeNull();
  });
});

describe("POST /api/signup", () => {
  it("answers a one-field body that carries nothing about the email", async () => {
    const app = appWith(stub());
    const response = await app.request("/api/signup", {
      method: "POST",
      headers: { "content-type": "application/json", "x-client-address": "203.0.113.9" },
      body: JSON.stringify({ email: "a@b.test", slug: "acme", defaultLocale: "en-US" }),
    });

    expect(response.status).toBe(202);
    const payload = await body(response);
    expect(apiSuccessSchema.parse(payload)).toBeTruthy();
    expect(payload.data).toEqual({ status: "pending_email" });
    expect(JSON.stringify(payload)).not.toContain("a@b.test");
  });

  it("rejects a malformed body with a code, not a 500", async () => {
    const app = appWith(stub());
    const response = await app.request("/api/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "not-an-email", slug: "acme", defaultLocale: "en-US" }),
    });
    expect(response.status).toBe(400);
    expect(await body(response)).toMatchObject({ code: "SIGNUP_INVALID_REQUEST" });
  });

  it("refuses a missing or unsupported site default with SIGNUP_INVALID_LOCALE and the field name", async () => {
    for (const bodyValue of [
      { email: "a@b.test", slug: "acme" },
      { email: "a@b.test", slug: "acme", defaultLocale: "sv-SE" },
      { email: "a@b.test", slug: "acme", defaultLocale: "en" },
      { email: "a@b.test", slug: "acme", defaultLocale: "not a locale" },
    ]) {
      const app = appWith(stub());
      const response = await app.request("/api/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(bodyValue),
      });
      expect(response.status).toBe(400);
      expect(await body(response)).toMatchObject({
        code: "SIGNUP_INVALID_LOCALE",
        details: { field: "defaultLocale" },
      });
    }
  });

  it("canonicalizes and passes the chosen default to the service", async () => {
    const service = stub();
    const app = appWith(service);
    const response = await app.request("/api/signup", {
      method: "POST",
      headers: { "content-type": "application/json", "x-client-address": "198.51.100.4" },
      body: JSON.stringify({ email: "a@b.test", slug: "acme", defaultLocale: "fr-ca" }),
    });
    expect(response.status).toBe(202);
    expect(service.request).toHaveBeenCalledWith({
      email: "a@b.test",
      slug: "acme",
      defaultLocale: "fr-CA",
      address: "198.51.100.4",
    });
  });

  it("passes the edge-stamped address to the service, not the proxy chain", async () => {
    const service = stub();
    const app = appWith(service);
    await app.request("/api/signup", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-client-address": "198.51.100.4",
        "x-forwarded-for": "10.0.0.1, 10.0.0.2",
      },
      body: JSON.stringify({ email: "a@b.test", slug: "acme", defaultLocale: "fr-CA" }),
    });
    expect(service.request).toHaveBeenCalledWith({
      email: "a@b.test",
      slug: "acme",
      defaultLocale: "fr-CA",
      address: "198.51.100.4",
    });
  });

  it("surfaces a rate limit as the error envelope **and** a Retry-After header", async () => {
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
      body: JSON.stringify({ email: "a@b.test", slug: "acme", defaultLocale: "en-US" }),
    });
    expect(response.status).toBe(429);
    // The header is what a browser or a retrying client honours; the old code promised it in a comment and did not set it.
    expect(response.headers.get("retry-after")).toBe("42");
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

  it("keeps the status token reachable when the tenant could not be created", async () => {
    const app = appWith(
      stub({
        verify: vi.fn(async () => {
          throw provisioningUnavailable("status-token-after-proof");
        }),
      }),
    );
    const response = await app.request("/api/signup/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "a-verification-token" }),
    });
    expect(response.status).toBe(503);
    const payload = await body(response);
    // Losing this would leave "request another link" as the only way back — a second claim for an already-proven address.
    expect((payload.details as Record<string, unknown>).statusToken).toBe(
      "status-token-after-proof",
    );
  });
});

describe("GET /api/signup/status and /api/signup/slug", () => {
  it("requires a token and answers the contract's status shape", async () => {
    const service = stub();
    const app = appWith(service);
    expect((await app.request("/api/signup/status")).status).toBe(400);

    const response = await app.request("/api/signup/status?token=status-token-1234567890");
    expect(response.status).toBe(200);
    const payload = await body(response);
    expect(apiSuccessSchema.parse(payload)).toBeTruthy();
    expect(payload.data).toMatchObject({ status: "provisioning", failure: null });
    // Polling does not take the caller's address: the bucket is the token.
    expect(service.status).toHaveBeenCalledWith({
      statusToken: "status-token-1234567890",
      steps: "v1",
    });
  });

  it("negotiates the default legacy six-step payload and the v2 opt-in over ?steps=", async () => {
    const six = [
      { name: "directory", status: "done" as const },
      { name: "identity", status: "done" as const },
      { name: "eval_account", status: "done" as const },
      { name: "layouts", status: "done" as const },
      { name: "site_locale", status: "done" as const },
      { name: "invite", status: "pending" as const },
    ];
    const service = stub({
      status: vi.fn(async (input: { statusToken: string; steps?: "v1" | "v2" }) => ({
        status: "provisioning" as const,
        slug: "acme",
        steps:
          input.steps === "v2"
            ? [
                ...six.slice(0, 5),
                { name: "notification_templates", status: "done" as const },
                six[5]!,
                { name: "future_step_name", status: "pending" as const },
              ]
            : six,
        loginUrl: "https://acme.example.test/login?redirect=%2Fadmin",
        failure: null,
      })),
    });
    const app = appWith(service);
    const url = "/api/signup/status?token=status-token-1234567890";

    // An old client / old open tab sends no `steps`: the answer is the frozen six-name vocabulary.
    const legacy = await app.request(url);
    expect(legacy.status).toBe(200);
    expect(((await body(legacy)).data as { steps: Array<{ name: string }> }).steps).toEqual(six);
    // `v1` is the same default; `v2` opts into the extended vocabulary.
    const explicitV1 = await app.request(`${url}&steps=v1`);
    expect(explicitV1.status).toBe(200);
    const v2 = await app.request(`${url}&steps=v2`);
    expect(v2.status).toBe(200);
    const v2Steps = ((await body(v2)).data as { steps: Array<{ name: string }> }).steps;
    expect(v2Steps.map((step) => step.name)).toContain("notification_templates");
    expect(v2Steps.map((step) => step.name)).toContain("future_step_name");
    expect(service.status).toHaveBeenNthCalledWith(1, {
      statusToken: "status-token-1234567890",
      steps: "v1",
    });
    expect(service.status).toHaveBeenNthCalledWith(2, {
      statusToken: "status-token-1234567890",
      steps: "v1",
    });
    expect(service.status).toHaveBeenNthCalledWith(3, {
      statusToken: "status-token-1234567890",
      steps: "v2",
    });
  });

  it("answers slug availability as a boolean plus a reason, and buckets it by the caller's address", async () => {
    const service = stub();
    const app = appWith(service);
    const response = await app.request("/api/signup/slug?slug=acme", {
      headers: { "x-client-address": "198.51.100.8" },
    });
    expect(response.status).toBe(200);
    expect((await body(response)).data).toEqual({ slug: "acme", available: true, reason: null });
    // Anonymous + two indexed reads per call: the address must reach the limiter, not be read for nobody.
    expect(service.slugAvailability).toHaveBeenCalledWith({
      slug: "acme",
      address: "198.51.100.8",
    });
  });
});

describe("the constant body", () => {
  it("is exactly one field — the property that makes the endpoint safe to publish", () => {
    expect(Object.keys(pendingEmailBody())).toEqual(["status"]);
    expect(pendingEmailBody()).toEqual({ status: "pending_email" });
  });
});
