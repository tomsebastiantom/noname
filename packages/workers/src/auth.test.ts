import { describe, expect, it, vi } from "vitest";
import { parseToken, unauthenticatedResponse } from "./auth";
import type { Env } from "./types";

const env = {
  ZITADEL_ISSUER: "https://issuer.test",
  ZITADEL_CLIENT_ID: "client-id",
  ZITADEL_PROJECT_ID: "project-id",
  ZITADEL_PLATFORM_PROJECT_ID: "platform-project",
} as unknown as Env;

function request(headers: Record<string, string> = {}, path = "/api/flags"): Request {
  return new Request(`http://store.test${path}`, { headers });
}

describe("token outcome", () => {
  it("reports 'none' when no credential was presented", async () => {
    const outcome = await parseToken(request(), env, { verify: vi.fn() });

    expect(outcome).toEqual({ kind: "none" });
  });

  it("distinguishes a thrown verification (infrastructure) from an invalid token", async () => {
    const outcome = await parseToken(request({ Authorization: "Bearer a.b.c" }), env, {
      verify: vi.fn(async () => {
        throw new Error("jwks fetch failed");
      }),
    });

    // The old tryParseJwt collapsed this into `null`, i.e. "anonymous".
    expect(outcome).toEqual({
      kind: "invalid",
      reason: "verification_error",
      detail: "jwks fetch failed",
    });
  });

  it("reports an invalid token with the verifier's reason", async () => {
    const outcome = await parseToken(request({ Authorization: "Bearer a.b.c" }), env, {
      verify: vi.fn(async () => ({ valid: false, reason: "expired" })),
    });

    expect(outcome).toMatchObject({ kind: "invalid", reason: "invalid_token" });
    if (outcome.kind === "invalid") expect(outcome.detail).toContain("expired");
  });

  it("answers API callers with 401 and the failure code", () => {
    const response = unauthenticatedResponse(request(), env, {
      kind: "invalid",
      reason: "verification_error",
      detail: "jwks fetch failed",
    });

    expect(response.status).toBe(401);
  });

  it("still redirects browser navigations to login", () => {
    const response = unauthenticatedResponse(request({}, "/admin"), env, { kind: "none" });

    expect(response.status).toBe(302);
  });
});
