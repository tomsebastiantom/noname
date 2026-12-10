import { describe, expect, it } from "vitest";
import {
  type AdminRosterEntry,
  LAST_ADMIN_REFUSAL,
  lastAdminRefusal,
  USER_STATE_ACTIVE,
  withOrgAdminLock,
} from "./last-admin";

/**
 * The last-admin guard (ADMIN-ACCESS…UX §5.5): an action may not take **active** admins from 1 to 0.
 *
 * The rule is pure so the interesting cases are readable without a token, a ZITADEL call or a route: the route reads
 * the roster, this decides, and only the serialization around that pair needs the process.
 */
const ACTIVE = USER_STATE_ACTIVE;
const INACTIVE = "USER_STATE_INACTIVE";
const INITIAL = "USER_STATE_INITIAL";
const SUSPENDED = "USER_STATE_SUSPENDED";
const DELETED = "USER_STATE_DELETED";

function roster(...rows: Array<[userId: string, role: string, state: string]>): AdminRosterEntry[] {
  return rows.map(([userId, role, state]) => ({ userId, role, state }));
}

describe("last active admin guard", () => {
  it("refuses demoting the only active admin (1 → 0)", () => {
    const refusal = lastAdminRefusal({
      roster: roster(["a1", "admin", ACTIVE]),
      targetUserId: "a1",
      action: "change_role",
      nextRole: "editor",
    });
    expect(refusal).toBe(LAST_ADMIN_REFUSAL);
    expect(refusal?.toLowerCase()).toContain("add another admin first");
  });

  it("refuses removing the staff role of the only active admin", () => {
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE]),
        targetUserId: "a1",
        action: "remove_role",
      }),
    ).toBe(LAST_ADMIN_REFUSAL);
  });

  it("refuses deactivating the only active admin", () => {
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE]),
        targetUserId: "a1",
        action: "deactivate",
      }),
    ).toBe(LAST_ADMIN_REFUSAL);
  });

  it("allows self-demotion when another active admin remains (2 → 1)", () => {
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE], ["a2", "admin", ACTIVE]),
        targetUserId: "a1",
        action: "change_role",
        nextRole: "editor",
      }),
    ).toBeNull();
  });

  it("allows a role change that keeps the admin role", () => {
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE]),
        targetUserId: "a1",
        action: "change_role",
        nextRole: "admin",
      }),
    ).toBeNull();
  });

  it("does not count an inactive admin", () => {
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE], ["a2", "admin", INACTIVE]),
        targetUserId: "a1",
        action: "change_role",
        nextRole: "editor",
      }),
    ).toBe(LAST_ADMIN_REFUSAL);
  });

  it("does not count a pending invite", () => {
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE], ["a2", "admin", INITIAL]),
        targetUserId: "a1",
        action: "deactivate",
      }),
    ).toBe(LAST_ADMIN_REFUSAL);
  });

  it("does not count a suspended or deleted admin", () => {
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE], ["a2", "admin", SUSPENDED]),
        targetUserId: "a1",
        action: "deactivate",
      }),
    ).toBe(LAST_ADMIN_REFUSAL);
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE], ["a2", "admin", DELETED]),
        targetUserId: "a1",
        action: "remove_role",
      }),
    ).toBe(LAST_ADMIN_REFUSAL);
  });

  it("does not count a same-state admin whose staff role is not admin", () => {
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE], ["a2", "access_manager", ACTIVE]),
        targetUserId: "a1",
        action: "remove_role",
      }),
    ).toBe(LAST_ADMIN_REFUSAL);
  });

  it("allows removing a non-admin while one active admin exists", () => {
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE], ["e1", "editor", ACTIVE]),
        targetUserId: "e1",
        action: "deactivate",
      }),
    ).toBeNull();
  });

  it("allows deactivating an admin who is already inactive", () => {
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE], ["a2", "admin", INACTIVE]),
        targetUserId: "a2",
        action: "deactivate",
      }),
    ).toBeNull();
  });

  it("ignores a target that is not in the roster", () => {
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE]),
        targetUserId: "missing",
        action: "deactivate",
      }),
    ).toBeNull();
  });
});

describe("per-org admin policy serialization", () => {
  it("never runs two checks for the same org at once", async () => {
    let active = 0;
    let maxActive = 0;
    const task = () =>
      withOrgAdminLock("org-1", async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 1));
        active -= 1;
      });

    await Promise.all([task(), task(), task()]);

    expect(maxActive).toBe(1);
  });

  it("still runs different orgs concurrently", async () => {
    let active = 0;
    let maxActive = 0;
    const task = (orgId: string) =>
      withOrgAdminLock(orgId, async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 1));
        active -= 1;
      });

    await Promise.all([task("org-1"), task("org-2")]);

    expect(maxActive).toBe(2);
  });

  it("keeps the queue for one org usable after a failed action", async () => {
    await expect(
      withOrgAdminLock("org-1", async () => {
        throw new Error("adapter down");
      }),
    ).rejects.toThrow("adapter down");

    await expect(withOrgAdminLock("org-1", async () => "ok")).resolves.toBe("ok");
  });
});
