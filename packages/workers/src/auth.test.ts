import { zitadelProjectRolesClaimKey } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { parseToken, unauthenticatedResponse } from "./auth";
import type { Env } from "./types";
import { registerEdgeVerticalManifests } from "./vertical-manifests";

// The edge carries only keys a registered manifest declares, so the vocabulary must exist here first.
registerEdgeVerticalManifests();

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

/**
 * D-001c — what the verified token hands the assertion boundary.
 *
 * These run the real resolver (`resolveIdentityFromTokenPayload`) with an injected verifier, so the
 * platform role list and the vertical role list are both evidence of the same parse the proxy mints
 * from.
 */
describe("identity facts for the assertion", () => {
  function verified(payload: Record<string, unknown>) {
    return { verify: vi.fn(async () => ({ valid: true, payload })) };
  }

  it("carries a declared vertical role key with the platform roles, and drops an undeclared one", async () => {
    const outcome = await parseToken(
      request({ Authorization: "Bearer a.b.c" }),
      env,
      verified({
        sub: "user-1",
        [zitadelProjectRolesClaimKey("project-id")]: {
          admin: { orgId: "org-1" },
          "commerce:operator": { orgId: "org-1" },
          "commerce:ghost": { orgId: "org-1" },
        },
      }),
    );

    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    // Kernel consumers keep staff roles only; the vertical keys travel beside them.
    expect(outcome.context.roles).toEqual(["admin"]);
    expect(outcome.context.verticalRoles).toEqual(["commerce:operator"]);
  });

  it("leaves the context unchanged for a token without a vertical role", async () => {
    const outcome = await parseToken(
      request({ Authorization: "Bearer a.b.c" }),
      env,
      verified({
        sub: "user-1",
        [zitadelProjectRolesClaimKey("project-id")]: { editor: { orgId: "org-1" } },
      }),
    );

    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    expect(outcome.context).toEqual({
      orgId: "",
      userId: "user-1",
      roles: ["editor"],
      role: "editor",
      verticalRoles: [],
    });
  });

  /**
   * D-001c review: the edge dropped `allowProjectIdFallback` on purpose.
   *
   * That flag scans every project-role claim in the token, so a role granted in an unrelated project would
   * read as this project's — and once vertical keys cross the boundary, that foreign grant would become
   * assertable to the origin. A Worker has no `NODE_ENV=production` fence to gate it on, so it must not
   * exist here at all. The old env value is passed deliberately: it must be inert.
   */
  it("never reads a role claim from another project, whatever the env says", async () => {
    // An empty userinfo body: the resolver may fall back to userinfo, and this keeps it offline.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({})),
    );
    try {
      const outcome = await parseToken(
        request({ Authorization: "Bearer a.b.c" }),
        { ...env, ZITADEL_ALLOW_PROJECT_ID_FALLBACK: "true" } as unknown as Env,
        verified({
          sub: "user-1",
          [zitadelProjectRolesClaimKey("unrelated-project")]: {
            "commerce:operator": { orgId: "org-1" },
          },
        }),
      );

      expect(outcome.kind).toBe("ok");
      if (outcome.kind !== "ok") return;
      // Not a platform role, so never in `roles`; and no declared-role filter lets a foreign claim through.
      expect(outcome.context.roles).toEqual([]);
      expect(outcome.context.verticalRoles).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
