import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetManagementTokenCache } from "../../../../kernel/auth/zitadel/management";
import { ConflictError, ServiceUnavailableError } from "../../../../kernel/errors/domain-error";
import { createIdentityService } from "../../identity-service";

/**
 * P2 review F1 (L90): the human-create path carries a one-time secret — the 32-byte Team-invite bootstrap password
 * or the user's chosen public-registration password. An echoing ZITADEL/proxy response must never put it into the
 * thrown error the route serialises, or into any log text. `registerHumanUser` opts into `v2Request`'s
 * `redactResponseBody`; this file proves the end-to-end boundary (real adapter + kernel + `v2Request`, only
 * `fetch` and the service-account exchange mocked) for direct create, Team invite, and public registration.
 *
 * Both ZITADEL search shapes are answered: management v1 (`/management/v1/users/_search`, the change) and the
 * old v2 `POST /users` (the parent path) — so the same tests run against parent `bf25d6e0` and fail on the echoed
 * secret / missing redaction rather than on a setup error.
 */
vi.mock("@noname/auth/service-account", () => ({
  requestServiceAccountToken: vi.fn(async () => ({
    ok: true,
    accessToken: "redaction-token",
    expiresIn: 3600,
    tokenType: "Bearer",
  })),
}));

const V1_SEARCH = "/management/v1/users/_search";
const V2_SEARCH = "/v2/users";
const V2_HUMAN = "/v2/users/human";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Echoes the create request body (including any password) in a failing response, per status. */
function mockZitadelEchoingCreate(status: number) {
  const creates: Array<{ password: string; body: Record<string, unknown> }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname;
    if (path === V1_SEARCH || path === V2_SEARCH) {
      // No existing user in this org: the create is attempted. (v2 is the parent lookup; v1 the change.)
      return jsonResponse({ result: [] });
    }
    if (path === V2_HUMAN) {
      const body = JSON.parse(String(init.body)) as {
        password?: { password?: string };
        username?: string;
      };
      const password = body.password?.password ?? "";
      creates.push({ password, body: body as Record<string, unknown> });
      const echo = `rejected request: ${JSON.stringify(body)}`;
      if (status === 409) {
        return jsonResponse({ code: 6, message: `user already exists; ${echo}` }, 409);
      }
      return jsonResponse({ code: 7, message: `invalid request; ${echo}` }, status);
    }
    throw new Error(`unexpected ZITADEL call: ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, creates };
}

const tenantSettings = {
  get: vi.fn(async () => ({
    id: "ts-1",
    orgId: "org-1",
    slug: "acme",
    locales: ["en-US"],
    defaultLocale: "en-US",
    seo: {},
    integrations: {},
    auth: { allowSignUp: true, allowPassword: true },
  })),
  upsert: vi.fn(),
  resolveStoreSlug: vi.fn(),
};

function makeIdentity() {
  const notify = vi.fn(async () => ({ deliveryId: "d-1", jobId: "j-1" }));
  const issue = vi.fn(async (input: { slug: string; userId: string; orgId: string }) => ({
    url: `https://${input.slug}.example.test/login?userID=${input.userId}&code=CODE123&orgID=${input.orgId}`,
  }));
  const send = vi.fn(async () => ({ queued: true }));
  const identity = createIdentityService({
    tenantSettings: tenantSettings as never,
    assets: {} as never,
    content: { findByType: vi.fn() },
    avatarPointers: {} as never,
    avatarStorage: {} as never,
    notifications: { notify },
    setPasswordLinks: { issuer: { issue }, mail: { send } },
  });
  return { identity, notify, issue, send };
}

function capturedLogText(spy: { mock: { calls: ReadonlyArray<ReadonlyArray<unknown>> } }): string {
  return spy.mock.calls
    .flat()
    .map((part) => String(part))
    .join(" ");
}

beforeEach(() => {
  process.env.ZITADEL_MACHINE_KEY_JSON = JSON.stringify({
    keyId: "kid-1",
    userId: "sa-user-1",
    key: "not-used-by-the-mock",
  });
  resetManagementTokenCache();
  tenantSettings.get.mockClear();
});

afterEach(() => {
  process.env.ZITADEL_MACHINE_KEY_JSON = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("human-create redaction (registerHumanUser / Team invite / public registration)", () => {
  it("registerHumanUser omits an echoing create error body and the registration password, keeping status + code", async () => {
    const password = "Known-Registration-Password-9x";
    const { creates } = mockZitadelEchoingCreate(400);
    const { registerHumanUser } = await import("./users");

    const error = await registerHumanUser("org-1", {
      email: "new@example.test",
      password,
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ServiceUnavailableError);
    const thrown = error as ServiceUnavailableError;
    expect(thrown.message).not.toContain(password);
    expect(thrown.message).toContain("response body redacted");
    expect(thrown.details).toEqual({ status: 400, code: 7 });
    // The request really carried the password (so the echo test is meaningful).
    expect(creates).toHaveLength(1);
    expect(creates[0]?.password).toBe(password);
  });

  it("inviteHumanUser (Team invite) keeps the 32-byte bootstrap password out of an echoing create error", async () => {
    const { creates } = mockZitadelEchoingCreate(500);
    const { inviteHumanUser } = await import("./users");

    const error = await inviteHumanUser("org-1", { email: "invitee@example.test" }).catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(ServiceUnavailableError);
    const thrown = error as ServiceUnavailableError;
    expect(creates).toHaveLength(1);
    const bootstrap = creates[0]?.password ?? "";
    expect(Buffer.from(bootstrap, "base64url")).toHaveLength(32);
    // The echoed response body contains the bootstrap password; the thrown error must not.
    expect(thrown.message).not.toContain(bootstrap);
    expect(thrown.message).toContain("response body redacted");
    expect(thrown.details).toEqual({ status: 500, code: 7 });
  });

  it("Team invite service propagates the redacted error with no secret in the error or any log line", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const { creates } = mockZitadelEchoingCreate(400);
    const { identity, notify, issue, send } = makeIdentity();

    const error = await identity
      .inviteTeamUser("org-1", { email: "invitee@example.test", role: "editor" })
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ServiceUnavailableError);
    const thrown = error as ServiceUnavailableError;
    const bootstrap = creates[0]?.password ?? "";
    expect(bootstrap.length).toBeGreaterThan(20);
    expect(thrown.message).not.toContain(bootstrap);
    // No role/link/mail/welcome happened on the failed human create.
    expect(issue).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(capturedLogText(warn)).not.toContain(bootstrap);
    expect(capturedLogText(info)).not.toContain(bootstrap);
  });

  it("inviteHumanUser turns an echoing 409 create conflict into the typed another-organization Conflict, no secret", async () => {
    const { creates } = mockZitadelEchoingCreate(409);
    const { inviteHumanUser } = await import("./users");

    const error = await inviteHumanUser("org-1", { email: "foreign@example.test" }).catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(ConflictError);
    const thrown = error as ConflictError;
    const bootstrap = creates[0]?.password ?? "";
    expect(thrown.message).toMatch(/already exists in another organization/);
    expect(thrown.message).not.toContain(bootstrap);
    expect(thrown.details).toEqual({
      email: "foreign@example.test",
      scope: "another-organization",
    });
  });

  it("public registration (identity.register) surfaces an echoing 409 as a typed Conflict without the password", async () => {
    const password = "Public-Registration-Password-7z";
    const { creates } = mockZitadelEchoingCreate(409);
    const { identity } = makeIdentity();

    const error = await identity
      .register({ orgId: "org-1", email: "taken@example.test", password })
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ConflictError);
    const thrown = error as ConflictError;
    expect(thrown.message).not.toContain(password);
    expect(creates[0]?.password).toBe(password);
  });
});
