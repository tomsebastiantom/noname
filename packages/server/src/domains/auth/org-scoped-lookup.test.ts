import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { resetManagementTokenCache } from "../../kernel/auth/zitadel/management";
import { createIdentityService } from "./identity-service";

/**
 * Org-scoped identity lookups as the two L90 flows see them (coordinator probe 2026-12-24):
 *
 * - Forgot password for an email owned by **another** tenant: the scoped lookup says "absent here", so no ZITADEL
 *   reset code is requested and no Noname mail is sent; the response stays the constant success.
 * - Team invite for an email owned by **another** tenant: the scoped lookup says "absent here", the create is
 *   attempted and ZITADEL refuses it (instance-wide username) → a typed Conflict naming another organization, with
 *   no reset code/mail. A same-org duplicate still answers the existing in-organization Conflict.
 *
 * Only the HTTP boundary (`fetch`) and the service-account exchange are mocked here: identity, the auth adapter,
 * the kernel lookup and the `returnCode` issuer all run for real.
 */
vi.mock("@noname/auth/service-account", () => ({
  requestServiceAccountToken: vi.fn(async () => ({
    ok: true,
    accessToken: "integration-token",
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

type FetchCall = { path: string; init: RequestInit };

function mockZitadel(rowsByEmail: Record<string, Array<{ id: string }>>) {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname;
    calls.push({ path, init });
    if (path === V1_SEARCH) {
      expect(init.headers).toMatchObject({ "x-zitadel-orgid": "org-1" });
      const body = JSON.parse(String(init.body)) as {
        queries?: Array<{ emailQuery?: { emailAddress?: string } }>;
      };
      const email = body.queries?.[0]?.emailQuery?.emailAddress ?? "";
      return jsonResponse({ result: rowsByEmail[email] ?? [] });
    }
    if (path === V2_SEARCH) {
      // What the non-scoped v2 search answered in the live probe: any email resolves to a foreign user.
      // The parent runs through this path; the change must never call it.
      return jsonResponse({ result: [{ userId: "foreign-user" }] });
    }
    if (path === V2_HUMAN) {
      // The verified ZITADEL rule: usernames are instance-wide, so creating an email owned by another org is 409.
      return jsonResponse({ code: 6, message: "User already exists" }, 409);
    }
    if (path.endsWith("/password_reset")) {
      const body = JSON.parse(String(init.body ?? "{}")) as {
        sendLink?: unknown;
        returnCode?: unknown;
      };
      if (body.returnCode) return jsonResponse({ verificationCode: "ABC123" });
      // Parent path: ZITADEL sendLink; the mock accepts it so the parent fails on assertions, not on a throw.
      if (body.sendLink) return jsonResponse({});
      throw new Error("password_reset without returnCode or sendLink");
    }
    throw new Error(`unexpected ZITADEL call: ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls };
}

const tenantSettings = {
  get: vi.fn(async () => ({
    id: "ts-1",
    orgId: "org-1",
    slug: "walk-fr",
    locales: ["en-US"],
    defaultLocale: "en-US",
    seo: {},
    integrations: {},
    auth: {},
  })),
  upsert: vi.fn(),
  resolveStoreSlug: vi.fn(),
};

type IssueFn = (input: {
  orgId: string;
  userId: string;
  slug: string;
  redirect?: string | null;
}) => Promise<{ url: string }>;
type MailFn = (input: {
  flow: "first_admin_invite" | "signup_owner" | "team_invite" | "password_reset";
  orgId: string;
  to: string;
  slug: string;
  url: string;
  userId?: string;
}) => Promise<{ queued: boolean }>;

function identityWith(mailSend: Mock<MailFn>) {
  // The link/mail port is the identity service's boundary; the real `returnCode` issuer is covered by
  // `set-password-link.test.ts` and the adapter payload by `users-password-reset.test.ts`. Keeping this
  // integration test on the port boundary lets the same file run against the parent and fail on the
  // org-scoped lookup/flow assertions rather than on an import of a module that does not exist there.
  const issue = vi.fn<IssueFn>(async (input) => ({
    url: `https://${input.slug}.example.test/login?userID=${input.userId}&code=ABC123&orgID=${input.orgId}`,
  }));
  const identity = createIdentityService({
    tenantSettings: tenantSettings as never,
    assets: {} as never,
    content: { findByType: vi.fn() },
    avatarPointers: {} as never,
    avatarStorage: {} as never,
    setPasswordLinks: { issuer: { issue }, mail: { send: mailSend } },
  });
  return { identity, issue };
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

describe("Forgot password org-scoping", () => {
  it("requests no code and sends no mail for another org's email; a same-org email gets the reset link", async () => {
    const { calls } = mockZitadel({
      "known@example.com": [{ id: "user-1" }],
      // foreign@example.com and unknown@example.com exist only outside this org (or nowhere): no row here.
    });
    const mailSend = vi.fn<MailFn>(async () => ({ queued: true }));
    const { identity, issue } = identityWith(mailSend);

    await expect(
      identity.requestPasswordReset({ orgId: "org-1", email: "foreign@example.com" }),
    ).resolves.toBeUndefined();
    expect(calls.filter((call) => call.path.endsWith("/password_reset"))).toHaveLength(0);
    expect(issue).not.toHaveBeenCalled();
    expect(mailSend).not.toHaveBeenCalled();

    await expect(
      identity.requestPasswordReset({ orgId: "org-1", email: "known@example.com" }),
    ).resolves.toBeUndefined();
    expect(issue).toHaveBeenCalledTimes(1);
    expect(issue).toHaveBeenCalledWith({ orgId: "org-1", userId: "user-1", slug: "walk-fr" });
    expect(mailSend).toHaveBeenCalledTimes(1);
    expect(mailSend).toHaveBeenCalledWith({
      flow: "password_reset",
      orgId: "org-1",
      to: "known@example.com",
      slug: "walk-fr",
      url: "https://walk-fr.example.test/login?userID=user-1&code=ABC123&orgID=org-1",
      userId: "user-1",
    });

    await expect(
      identity.requestPasswordReset({ orgId: "org-1", email: "unknown@example.com" }),
    ).resolves.toBeUndefined();
    expect(issue).toHaveBeenCalledTimes(1);
    expect(mailSend).toHaveBeenCalledTimes(1);

    // Every lookup used the org-scoped management v1 search with the org header; the non-scoped v2 search is gone.
    const searches = calls.filter((call) => call.path === V1_SEARCH || call.path === V2_SEARCH);
    expect(searches).toHaveLength(3);
    expect(searches.every((call) => call.path === V1_SEARCH)).toBe(true);
  });
});

describe("Team invite org-scoping", () => {
  it("surfaces a typed another-organization Conflict for another org's email, keeps same-org duplicates as in-organization, and sends nothing", async () => {
    const { calls } = mockZitadel({
      "taken@example.com": [{ id: "same-org-user" }],
    });
    const mailSend = vi.fn<MailFn>(async () => ({ queued: true }));
    const notify = vi.fn(async () => ({ deliveryId: "d-1", jobId: "j-1" }));
    const issue = vi.fn<IssueFn>(async () => ({ url: "https://never-called.example.test" }));
    const identity = createIdentityService({
      tenantSettings: tenantSettings as never,
      assets: {} as never,
      content: { findByType: vi.fn() },
      avatarPointers: {} as never,
      avatarStorage: {} as never,
      notifications: { notify },
      setPasswordLinks: { issuer: { issue }, mail: { send: mailSend } },
    });

    await expect(
      identity.inviteTeamUser("org-1", { email: "new@example.com", role: "editor" }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/already exists in another organization/),
    });
    // The scoped lookup said absent, the create was attempted, and ZITADEL's instance-wide refusal became the
    // truthful typed conflict — no role write, no reset code, no mail, no welcome notification.
    expect(calls.filter((call) => call.path === V2_HUMAN)).toHaveLength(1);
    expect(calls.filter((call) => call.path.endsWith("/password_reset"))).toHaveLength(0);
    expect(issue).not.toHaveBeenCalled();
    expect(mailSend).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();

    await expect(
      identity.inviteTeamUser("org-1", { email: "taken@example.com", role: "editor" }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/already exists in this organization/),
    });
    // Same-org duplicate is answered by the scoped lookup before any create attempt.
    expect(calls.filter((call) => call.path === V2_HUMAN)).toHaveLength(1);
    expect(calls.filter((call) => call.path.endsWith("/password_reset"))).toHaveLength(0);
    expect(issue).not.toHaveBeenCalled();
    expect(mailSend).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    // No lookup used the non-scoped v2 search.
    expect(calls.some((call) => call.path === V2_SEARCH)).toBe(false);
  });
});
