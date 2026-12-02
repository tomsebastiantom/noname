import { beforeEach, describe, expect, it, vi } from "vitest";

const v2Request = vi.fn();
vi.mock("../../../../kernel/auth/zitadel/management", () => ({
  getManagementToken: vi.fn(async () => "token"),
  v2Request: (...args: unknown[]) => v2Request(...args),
}));

const { listOrgUsers } = await import("./users");

/** One ZITADEL user row, shaped the way the adapter reads it. */
function row(n: number) {
  return {
    userId: `u-${n}`,
    human: { email: { email: `user${n}@example.com` }, profile: { displayName: `User ${n}` } },
    state: "USER_STATE_ACTIVE",
  };
}

describe("listOrgUsers paging", () => {
  beforeEach(() => v2Request.mockReset());

  it("requests further pages while a page comes back full", async () => {
    v2Request
      .mockResolvedValueOnce({ result: Array.from({ length: 100 }, (_, i) => row(i)) })
      .mockResolvedValueOnce({ result: [row(100), row(101)] });

    const users = await listOrgUsers("org-1");

    expect(users).toHaveLength(102);
    expect(v2Request).toHaveBeenCalledTimes(2);
    // The second call must carry the offset, or it would re-read the first page.
    expect(v2Request.mock.calls[1]?.[3]).toMatchObject({ offset: 100, limit: 100 });
  });

  it("stops after a short page", async () => {
    v2Request.mockResolvedValueOnce({ result: [row(0), row(1)] });

    const users = await listOrgUsers("org-1");

    expect(users).toHaveLength(2);
    expect(v2Request).toHaveBeenCalledTimes(1);
  });

  it("returns nothing for an organisation with no members", async () => {
    v2Request.mockResolvedValueOnce({ result: [] });

    await expect(listOrgUsers("org-1")).resolves.toEqual([]);
    expect(v2Request).toHaveBeenCalledTimes(1);
  });
});
