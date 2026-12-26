import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./guards", () => ({
  requireAuthenticatedUser: vi.fn(),
}));

vi.mock("../zitadel/authorizations", () => ({
  listProjectAuthorizations: vi.fn(),
}));

const { findZitadelUserByIdMock } = vi.hoisted(() => ({ findZitadelUserByIdMock: vi.fn() }));
vi.mock("../zitadel/users", () => ({ findZitadelUserById: findZitadelUserByIdMock }));

import { clearProjectRolesCache } from "../service-authorizations";
import { listProjectAuthorizations } from "../zitadel/authorizations";
import { requireAuthenticatedUser } from "./guards";
import { requirePlatformOperator } from "./platform-guard";

const PLATFORM_ORG = "platform-org";
const PLATFORM_PROJECT = "platform-project";

function app(orgId: string) {
  const instance = new Hono();
  instance.use("*", async (c, next) => {
    c.set("orgId", orgId);
    await next();
  });
  instance.get("/", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    return c.json({ userId: operator.userId, roles: operator.roles });
  });
  instance.get("/email", async (c) => {
    const operator = await requirePlatformOperator(c, { withEmail: true });
    if (operator instanceof Response) return operator;
    return c.json({ userId: operator.userId, email: operator.email ?? null });
  });
  return instance;
}

beforeEach(() => {
  clearProjectRolesCache();
  process.env.PLATFORM_ORG_ID = PLATFORM_ORG;
  process.env.ZITADEL_PLATFORM_PROJECT_ID = PLATFORM_PROJECT;
  vi.mocked(requireAuthenticatedUser).mockResolvedValue({
    userId: "sa-1",
    userToken: "token",
    payload: { sub: "sa-1" },
  });
  vi.mocked(listProjectAuthorizations).mockResolvedValue([
    { user: { id: "sa-1" }, roles: [{ key: "platform_operator" }] },
  ]);
});

afterEach(() => {
  delete process.env.PLATFORM_ORG_ID;
  delete process.env.ZITADEL_PLATFORM_PROJECT_ID;
  vi.clearAllMocks();
});

describe("requirePlatformOperator", () => {
  it("accepts a service account with the platform_operator role", async () => {
    const response = await app(PLATFORM_ORG).request("/");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId: "sa-1", roles: ["platform_operator"] });
    expect(listProjectAuthorizations).toHaveBeenCalledWith(PLATFORM_ORG, PLATFORM_PROJECT);
  });

  it("rejects a token from another org", async () => {
    const response = await app("tenant-org").request("/");
    expect(response.status).toBe(403);
  });

  it("rejects a service account without the role", async () => {
    vi.mocked(listProjectAuthorizations).mockResolvedValue([
      { user: { id: "sa-1" }, roles: [{ key: "eval_operator" }] },
    ]);

    const response = await app(PLATFORM_ORG).request("/");
    expect(response.status).toBe(403);
  });

  it("fails closed (403, not 500) when the role resolver is unavailable", async () => {
    vi.mocked(listProjectAuthorizations).mockRejectedValueOnce(new Error("zitadel unavailable"));

    const response = await app(PLATFORM_ORG).request("/");

    expect(response.status).toBe(403);
  });

  it("fails closed when the platform org is not configured", async () => {
    delete process.env.PLATFORM_ORG_ID;
    const response = await app(PLATFORM_ORG).request("/");
    expect(response.status).toBe(503);
  });

  it("resolves the operator email only when asked, preferring the verified token claim", async () => {
    vi.mocked(requireAuthenticatedUser).mockResolvedValue({
      userId: "sa-1",
      userToken: "token",
      payload: { sub: "sa-1", email: "Operator@Example.test" },
    });
    findZitadelUserByIdMock.mockReset();

    const response = await app(PLATFORM_ORG).request("/email");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId: "sa-1", email: "operator@example.test" });
    // A claim is free: no IdP read is made when the token already carries the email.
    expect(findZitadelUserByIdMock).not.toHaveBeenCalled();
  });

  it("falls back to one ZITADEL user read when the token has no email claim", async () => {
    findZitadelUserByIdMock.mockResolvedValue({
      userId: "sa-1",
      email: "Operator@Example.test",
      displayName: null,
      state: null,
    });

    const response = await app(PLATFORM_ORG).request("/email");
    expect(await response.json()).toEqual({ userId: "sa-1", email: "operator@example.test" });
    expect(findZitadelUserByIdMock).toHaveBeenCalledWith(PLATFORM_ORG, "sa-1");
  });

  it("treats an unresolvable operator email as null (advisory) without failing the guard", async () => {
    findZitadelUserByIdMock.mockRejectedValue(new Error("management API unavailable"));

    const response = await app(PLATFORM_ORG).request("/email");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId: "sa-1", email: null });
  });
});
