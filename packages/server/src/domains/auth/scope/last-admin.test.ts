import { describe, expect, it } from "vitest";
import {
  type AdminRosterEntry,
  LAST_ADMIN_REFUSAL,
  lastAdminRefusal,
  USER_STATE_ACTIVE,
} from "./last-admin";

/**
 * The last-admin guard (ADMIN-ACCESS…UX §5.5): an action may not take **active** admins from 1 to 0.
 *
 * The rule is pure so the interesting cases are readable without a token, a ZITADEL call or a route: the route reads
 * the roster, this decides, and the cross-replica serialization is the injected org lock's job (see
 * `composition.lock.test.ts`).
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

  it("counts a duplicated roster row once, so a paging shift cannot inflate 1 → 2", () => {
    // A roster that listed the same admin twice would otherwise read as "another admin remains" and allow the 1 → 0
    // transition. The count is by userId, not by array entry.
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE], ["a1", "admin", ACTIVE], ["a2", "admin", INACTIVE]),
        targetUserId: "a1",
        action: "deactivate",
      }),
    ).toBe(LAST_ADMIN_REFUSAL);
  });

  it("still allows the transition when two distinct active admins are listed with a duplicate", () => {
    expect(
      lastAdminRefusal({
        roster: roster(["a1", "admin", ACTIVE], ["a1", "admin", ACTIVE], ["a2", "admin", ACTIVE]),
        targetUserId: "a1",
        action: "remove_role",
      }),
    ).toBeNull();
  });
});
