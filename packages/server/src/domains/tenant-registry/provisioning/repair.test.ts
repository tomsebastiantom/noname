import { describe, expect, it, vi } from "vitest";
import {
  isStaleInitialInviteError,
  parseRepairArgs,
  type RepairDeps,
  type RepairProvisioningRecord,
  runRepairFirstAdmins,
  tenantOrgsForRepair,
} from "./repair";
import { TENANT_PROJECT_ROLE_KEYS } from "./service";

const CATALOG = [...TENANT_PROJECT_ROLE_KEYS];
const NARROW = ["eval_reader"];

const digest = {
  orgId: "org-alpha",
  email: "legacy@example.com",
  userId: "init-1",
};

function fakeDeps(overrides: Partial<RepairDeps> = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const deps: RepairDeps = {
    listTenants: vi.fn(async () => [{ orgId: "org-alpha", slug: "alpha" }]),
    listInitialUsers: vi.fn(async () => []),
    listOrgOwnerUserIds: vi.fn(async () => []),
    readGrantRoleKeys: vi.fn(async () => [...CATALOG]),
    ensureGrant: vi.fn(async () => {
      calls.push("ensureGrant");
    }),
    getProvisioning: vi.fn(
      async (): Promise<RepairProvisioningRecord | null> => ({
        steps: {
          invite: { status: "done", detail: { userId: "active-1", email: "active@example.com" } },
        },
        lastError: null,
      }),
    ),
    deleteInitialUser: vi.fn(async () => {
      calls.push("delete");
    }),
    invite: vi.fn(async () => {
      calls.push("invite");
      return { userId: "active-2" };
    }),
    convertWithoutRecord: vi.fn(async () => {
      calls.push("convertWithoutRecord");
      return { userId: "active-2" };
    }),
    clearStaleInviteError: vi.fn(async () => {
      calls.push("clearStaleInviteError");
    }),
    issueInviteLink: vi.fn(async () => ({
      url: "http://alpha.localhost:5173/login?userID=active-2&code=C&orgID=org-alpha&redirect=%2Fadmin",
    })),
    sendSetPasswordMail: vi.fn(async () => {
      calls.push("mail");
      return { queued: true };
    }),
    recordRepairAudit: vi.fn(async () => {
      calls.push("audit");
    }),
    delay: vi.fn(async () => undefined),
    log: (line: string) => logs.push(line),
    ...overrides,
  };
  return { deps, calls, logs };
}

describe("parseRepairArgs", () => {
  it("defaults to dry-run with both scopes", () => {
    expect(parseRepairArgs([])).toEqual({
      ok: true,
      args: { apply: false, grantsOnly: false, initialOnly: false, help: false },
    });
  });

  it("parses --apply and the two narrow flags", () => {
    expect(parseRepairArgs(["--apply"])).toEqual({
      ok: true,
      args: { apply: true, grantsOnly: false, initialOnly: false, help: false },
    });
    const grants = parseRepairArgs(["--grants-only"]);
    expect(grants.ok && grants.args.grantsOnly && !grants.args.initialOnly).toBe(true);
    const initial = parseRepairArgs(["--initial-only"]);
    expect(initial.ok && initial.args.initialOnly && !initial.args.grantsOnly).toBe(true);
  });

  it("rejects combining the two narrow flags", () => {
    const parsed = parseRepairArgs(["--grants-only", "--initial-only"]);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(/cannot be combined/);
  });

  it("rejects an unknown flag instead of ignoring it", () => {
    const parsed = parseRepairArgs(["--applyy"]);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(/Unknown option/);
  });

  it("accepts --help and -h", () => {
    for (const flag of ["--help", "-h"]) {
      const parsed = parseRepairArgs([flag]);
      expect(parsed.ok && parsed.args.help).toBe(true);
    }
  });
});

describe("tenantOrgsForRepair", () => {
  it("excludes the platform org and any row flagged platform", () => {
    const entries = [
      { orgId: "platform-org", slug: "noname-platform", isPlatform: true },
      { orgId: "platform-org-2", slug: "platform", isPlatform: true },
      { orgId: "org-a", slug: "alpha", isPlatform: false },
      { orgId: "org-b", slug: "beta" },
    ];
    expect(tenantOrgsForRepair(entries, "platform-org")).toEqual([
      { orgId: "org-a", slug: "alpha" },
      { orgId: "org-b", slug: "beta" },
    ]);
  });
});

describe("isStaleInitialInviteError", () => {
  it("matches only the typed INITIAL marker or the repair command", () => {
    expect(
      isStaleInitialInviteError(
        "first-admin invite for x found an existing user (u) in state USER_STATE_INITIAL: ... run `pnpm platform:repair-first-admins --apply`",
      ),
    ).toBe(true);
    expect(
      isStaleInitialInviteError("run pnpm platform:repair-first-admins --apply to convert"),
    ).toBe(true);
  });

  it("does not match unrelated failures that merely contain 'initial'", () => {
    expect(
      isStaleInitialInviteError(
        "no site locale initializer configured; cannot make a tenant ready without an explicit default",
      ),
    ).toBe(false);
    expect(isStaleInitialInviteError("initial run failed for another reason")).toBe(false);
    expect(isStaleInitialInviteError(null)).toBe(false);
    expect(isStaleInitialInviteError("")).toBe(false);
  });
});

describe("runRepairFirstAdmins — dry run writes nothing", () => {
  it("reports a complete grant and writes nothing", async () => {
    const { deps, calls, logs } = fakeDeps();
    const summary = await runRepairFirstAdmins(
      { apply: false, grantsOnly: false, initialOnly: false },
      deps,
    );
    expect(summary).toMatchObject({
      dryRun: true,
      tenants: 1,
      grantsWouldChange: 0,
      grantsChanged: 0,
      initialWouldConvert: 0,
      converted: 0,
      failures: 0,
    });
    expect(calls).toEqual([]);
    expect(logs.some((line) => line.includes("DRY RUN"))).toBe(true);
    expect(logs.some((line) => line.includes("grant org=org-alpha slug=alpha: complete"))).toBe(
      true,
    );
    expect(logs.at(-1)).toMatch(/summary: tenants=1 grantsWouldChange=0/);
  });

  it("reports a narrow grant as would-update and does not ensure it", async () => {
    const { deps, calls, logs } = fakeDeps({
      readGrantRoleKeys: vi.fn(async () => [...NARROW]),
    });
    const summary = await runRepairFirstAdmins(
      { apply: false, grantsOnly: false, initialOnly: false },
      deps,
    );
    expect(summary.grantsWouldChange).toBe(1);
    expect(summary.results[0]?.grant).toEqual({
      status: "would-update",
      missing: CATALOG.filter((key) => !NARROW.includes(key)),
    });
    expect(calls).toEqual([]);
    expect(logs.some((line) => line.includes("would update"))).toBe(true);
  });

  it("reports an INITIAL ORG_OWNER as would-convert and writes nothing", async () => {
    const { deps, calls, logs } = fakeDeps({
      listInitialUsers: vi.fn(async () => [digest]),
      listOrgOwnerUserIds: vi.fn(async () => [digest.userId]),
    });
    const summary = await runRepairFirstAdmins(
      { apply: false, grantsOnly: false, initialOnly: false },
      deps,
    );
    expect(summary.initialWouldConvert).toBe(1);
    expect(summary.results[0]?.initial).toEqual([
      {
        userId: digest.userId,
        email: digest.email,
        reason: "ORG_OWNER",
        status: "would-convert",
        warnings: [],
      },
    ]);
    expect(calls).toEqual([]);
    expect(logs.some((line) => line.includes("would convert user=init-1"))).toBe(true);
  });

  it("finds an INITIAL user referenced by the invite step even without ORG_OWNER", async () => {
    const { deps } = fakeDeps({
      listInitialUsers: vi.fn(async () => [digest]),
      listOrgOwnerUserIds: vi.fn(async () => []),
      getProvisioning: vi.fn(async () => ({
        steps: { invite: { status: "failed", detail: { userId: "init-1" } } },
        lastError: "first-admin invite ... INITIAL ...",
      })),
    });
    const summary = await runRepairFirstAdmins(
      { apply: false, grantsOnly: false, initialOnly: false },
      deps,
    );
    expect(summary.results[0]?.initial[0]).toMatchObject({
      userId: "init-1",
      reason: "STEP_REFERENCE",
      status: "would-convert",
    });
  });

  it("ignores an INITIAL user that is neither ORG_OWNER nor referenced", async () => {
    const { deps, calls } = fakeDeps({
      listInitialUsers: vi.fn(async () => [digest]),
      listOrgOwnerUserIds: vi.fn(async () => ["someone-else"]),
      getProvisioning: vi.fn(async () => ({
        steps: { invite: { status: "done", detail: { userId: "active-1" } } },
        lastError: null,
      })),
    });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: true },
      deps,
    );
    expect(summary.initialWouldConvert).toBe(0);
    expect(calls).toEqual([]);
  });
});

describe("runRepairFirstAdmins — apply", () => {
  const initialDeps = (overrides: Partial<RepairDeps> = {}) =>
    fakeDeps({
      listInitialUsers: vi
        .fn()
        // first call = candidate discovery; the second call is waitForInitialUserGone after the delete.
        .mockResolvedValueOnce([digest])
        .mockResolvedValue([]),
      listOrgOwnerUserIds: vi.fn(async () => [digest.userId]),
      getProvisioning: vi.fn(async () => ({
        steps: { invite: { status: "failed" } },
        lastError: "first-admin invite for legacy@example.com ... USER_STATE_INITIAL ... repair",
      })),
      ...overrides,
    });

  it("expands a narrow grant (--grants-only) and audits the change", async () => {
    const readGrantRoleKeys = vi
      .fn()
      .mockResolvedValueOnce([...NARROW])
      .mockResolvedValue([...CATALOG]);
    const { deps, calls, logs } = fakeDeps({ readGrantRoleKeys });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: true, initialOnly: false },
      deps,
    );
    expect(summary.grantsChanged).toBe(1);
    expect(summary.converted).toBe(0);
    expect(summary.failures).toBe(0);
    expect(calls).toEqual(["ensureGrant", "audit"]);
    expect(deps.listInitialUsers).not.toHaveBeenCalled();
    expect(deps.recordRepairAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        grantChanged: true,
        ok: true,
        conversions: [],
        errors: [],
      }),
    );
    expect(logs.some((line) => line.includes("grant org=org-alpha slug=alpha: updated"))).toBe(
      true,
    );
  });

  it("converts an INITIAL ORG_OWNER through the normal invite path and sends the link", async () => {
    const { deps, calls, logs } = initialDeps();
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: true },
      deps,
    );
    expect(summary).toMatchObject({
      dryRun: false,
      initialWouldConvert: 1,
      converted: 1,
      failures: 0,
      grantsChanged: 0,
    });
    expect(calls).toEqual(["delete", "invite", "clearStaleInviteError", "mail", "audit"]);
    expect(deps.deleteInitialUser).toHaveBeenCalledWith("org-alpha", "init-1");
    expect(deps.invite).toHaveBeenCalledWith("org-alpha", "legacy@example.com");
    expect(deps.issueInviteLink).toHaveBeenCalledWith({
      orgId: "org-alpha",
      userId: "active-2",
      slug: "alpha",
    });
    expect(deps.sendSetPasswordMail).toHaveBeenCalledWith({
      orgId: "org-alpha",
      userId: "active-2",
      email: "legacy@example.com",
      slug: "alpha",
      url: expect.stringContaining("redirect=%2Fadmin"),
    });
    expect(deps.recordRepairAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-alpha",
        ok: true,
        conversions: [
          {
            email: "legacy@example.com",
            oldUserId: "init-1",
            newUserId: "active-2",
            mailQueued: true,
            warnings: [],
            stepUpdated: true,
          },
        ],
        errors: [],
      }),
    );
    expect(deps.ensureGrant).not.toHaveBeenCalled();
    expect(
      logs.some((line) =>
        line.includes("initial org=org-alpha slug=alpha: converted old=init-1 new=active-2"),
      ),
    ).toBe(true);
  });

  it("does both scopes with a single audit row per converted org", async () => {
    const readGrantRoleKeys = vi
      .fn()
      .mockResolvedValueOnce([...NARROW])
      .mockResolvedValue([...CATALOG]);
    const { deps, calls } = initialDeps({ readGrantRoleKeys });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: false },
      deps,
    );
    expect(summary.grantsChanged).toBe(1);
    expect(summary.converted).toBe(1);
    expect(summary.failures).toBe(0);
    expect(calls.filter((call) => call === "ensureGrant")).toHaveLength(1);
    expect(calls.filter((call) => call === "audit")).toHaveLength(1);
    expect(deps.recordRepairAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        grantChanged: true,
        ok: true,
        conversions: [expect.objectContaining({ newUserId: "active-2", stepUpdated: true })],
      }),
    );
  });

  it("is a no-op on a second apply (no grant change, no INITIAL user, no mail)", async () => {
    const { deps, calls, logs } = fakeDeps({
      listInitialUsers: vi.fn(async () => []),
      listOrgOwnerUserIds: vi.fn(async () => []),
    });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: false },
      deps,
    );
    expect(summary).toMatchObject({
      grantsChanged: 0,
      converted: 0,
      initialWouldConvert: 0,
      failures: 0,
    });
    expect(calls).toEqual([]);
    expect(logs.at(-1)).toMatch(/grantsChanged=0 initialWouldConvert=0 converted=0 failures=0/);
  });

  it("converts a legacy org with no provisioning record through ensureFirstAdmin and skips the step clear", async () => {
    const { deps, calls, logs } = initialDeps({ getProvisioning: vi.fn(async () => null) });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: true },
      deps,
    );
    expect(summary.converted).toBe(1);
    expect(calls).toContain("convertWithoutRecord");
    expect(calls).not.toContain("invite");
    expect(calls).not.toContain("clearStaleInviteError");
    expect(deps.convertWithoutRecord).toHaveBeenCalledWith("org-alpha", "legacy@example.com");
    expect(deps.recordRepairAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        conversions: [expect.objectContaining({ newUserId: "active-2", stepUpdated: false })],
      }),
    );
    expect(summary.results[0]?.initial[0]).toMatchObject({
      status: "converted",
      stepUpdated: false,
    });
    expect(
      logs.some((line) => line.includes("no provisioning record; invite step not updated")),
    ).toBe(true);
  });

  it("retries a typed stale-INITIAL invite refusal after the delete, then succeeds", async () => {
    const invite = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("still INITIAL"), { code: "FIRST_ADMIN_INITIAL_USER" }),
      )
      .mockResolvedValue({ userId: "active-2" });
    const { deps } = initialDeps({ invite });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: true },
      deps,
    );
    expect(summary.converted).toBe(1);
    expect(summary.failures).toBe(0);
    expect(invite).toHaveBeenCalledTimes(2);
    expect(deps.delay).toHaveBeenCalledWith(300);
  });

  it("reports a failure and audits it when the delete fails, without inviting", async () => {
    const { deps, calls } = initialDeps({
      deleteInitialUser: vi.fn(async () => {
        throw new Error("delete refused");
      }),
    });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: true },
      deps,
    );
    expect(summary.converted).toBe(0);
    expect(summary.failures).toBe(1);
    expect(summary.results[0]?.ok).toBe(false);
    expect(calls).not.toContain("invite");
    expect(deps.recordRepairAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        conversions: [],
        errors: [expect.stringContaining("delete refused")],
      }),
    );
  });

  it("reports a mail enqueue failure honestly while keeping the conversion", async () => {
    const { deps } = initialDeps({
      sendSetPasswordMail: vi.fn(async () => ({ queued: false })),
    });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: true },
      deps,
    );
    expect(summary.converted).toBe(1);
    expect(summary.failures).toBe(1);
    expect(summary.results[0]?.initial[0]).toMatchObject({
      status: "converted",
      newUserId: "active-2",
      mailQueued: false,
    });
    expect(summary.results[0]?.initial[0]?.warnings[0]).toMatch(/not queued/);
    expect(deps.recordRepairAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        conversions: [expect.objectContaining({ mailQueued: false, stepUpdated: true })],
      }),
    );
  });

  it("fails an org's grant scope typed when ensureGrant throws and still reports a failure", async () => {
    const { deps, logs } = fakeDeps({
      readGrantRoleKeys: vi.fn(async () => [...NARROW]),
      ensureGrant: vi.fn(async () => {
        throw new Error("grant update failed");
      }),
    });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: true, initialOnly: false },
      deps,
    );
    expect(summary.grantsChanged).toBe(0);
    expect(summary.failures).toBe(1);
    expect(summary.results[0]?.grant).toEqual({
      status: "failed",
      missing: [],
      error: "grant update failed",
    });
    expect(
      logs.some((line) =>
        line.includes("grant org=org-alpha slug=alpha: FAILED grant update failed"),
      ),
    ).toBe(true);
    expect(deps.recordRepairAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        grantError: "grant update failed",
        conversions: [],
        errors: [expect.stringContaining("grant update failed")],
      }),
    );
  });

  it("reports grant expansion caused implicitly by --initial-only (invite ensures the catalog)", async () => {
    const readGrantRoleKeys = vi
      .fn()
      .mockResolvedValueOnce([...NARROW])
      .mockResolvedValue([...CATALOG]);
    const { deps, calls } = initialDeps({ readGrantRoleKeys });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: true },
      deps,
    );
    expect(summary).toMatchObject({ grantsChanged: 1, converted: 1, failures: 0 });
    expect(calls).not.toContain("ensureGrant");
    expect(summary.results[0]?.grant).toMatchObject({
      status: "updated",
      added: CATALOG.filter((key) => !NARROW.includes(key)),
    });
    expect(deps.recordRepairAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        grantChanged: true,
        grantAdded: CATALOG.filter((key) => !NARROW.includes(key)),
        ok: true,
        conversions: [expect.objectContaining({ newUserId: "active-2" })],
      }),
    );
  });

  it("reports a grant that --initial-only could not repair and fails the org", async () => {
    const readGrantRoleKeys = vi.fn(async () => [...NARROW]);
    const { deps } = initialDeps({ readGrantRoleKeys });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: true },
      deps,
    );
    expect(summary.converted).toBe(1);
    expect(summary.failures).toBe(1);
    expect(summary.results[0]?.ok).toBe(false);
    expect(summary.results[0]?.grant.status).toBe("failed");
    expect(deps.recordRepairAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        conversions: [expect.objectContaining({ newUserId: "active-2" })],
      }),
    );
  });

  it("audits a failed INITIAL discovery plan instead of leaving only a nonzero exit", async () => {
    const { deps } = fakeDeps({
      listOrgOwnerUserIds: vi.fn(async () => {
        throw new Error("members read failed");
      }),
    });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: false },
      deps,
    );
    expect(summary.failures).toBe(1);
    expect(summary.results[0]?.ok).toBe(false);
    expect(deps.recordRepairAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        conversions: [],
        errors: [expect.stringContaining("members read failed")],
      }),
    );
  });

  it("records a grant failure alongside a successful conversion (never masks it as ok)", async () => {
    const { deps, calls } = initialDeps({
      readGrantRoleKeys: vi.fn(async () => [...NARROW]),
      ensureGrant: vi.fn(async () => {
        throw new Error("grant update failed");
      }),
    });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: false },
      deps,
    );
    expect(summary.converted).toBe(1);
    expect(summary.failures).toBe(1);
    expect(summary.results[0]?.ok).toBe(false);
    expect(calls.filter((call) => call === "audit")).toHaveLength(1);
    expect(deps.recordRepairAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        grantError: "grant update failed",
        conversions: [expect.objectContaining({ newUserId: "active-2" })],
      }),
    );
  });

  it("treats an audit-sink failure as a failure without flipping the completed conversion", async () => {
    const audit = vi.fn(async () => {
      throw new Error("audit down");
    });
    const { deps } = initialDeps({ recordRepairAudit: audit });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: true },
      deps,
    );
    expect(summary.converted).toBe(1);
    expect(summary.failures).toBe(1);
    expect(summary.results[0]?.initial[0]).toMatchObject({
      status: "converted",
      newUserId: "active-2",
    });
    expect(summary.results[0]?.ok).toBe(false);
    expect(summary.results[0]?.auditError).toBe("audit down");
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("dry-run --initial-only reports the grant that the invite path would expand", async () => {
    const readGrantRoleKeys = vi.fn(async () => [...NARROW]);
    const { deps, calls, logs } = fakeDeps({
      readGrantRoleKeys,
      listInitialUsers: vi.fn(async () => [digest]),
      listOrgOwnerUserIds: vi.fn(async () => [digest.userId]),
    });
    const summary = await runRepairFirstAdmins(
      { apply: false, grantsOnly: false, initialOnly: true },
      deps,
    );
    expect(summary).toMatchObject({ grantsWouldChange: 1, initialWouldConvert: 1 });
    expect(calls).toEqual([]);
    expect(logs.some((line) => line.includes("would update via invite"))).toBe(true);
  });

  it("treats the tenant that owns the project as grant-complete, without reading or writing a grant", async () => {
    // ZITADEL has no project grant for a project's own owner org (grant-to-self answers 400
    // "Project Grant is invalid"; live 2026-12-25, demo tenant yogastore). The repair must not fail there.
    const { deps, calls, logs } = fakeDeps({
      readProjectOwnerOrgId: vi.fn(async () => "org-alpha"),
      readGrantRoleKeys: vi.fn(async () => ["eval_reader"]),
    });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: true, initialOnly: false },
      deps,
    );
    expect(summary).toMatchObject({ grantsChanged: 0, failures: 0, tenants: 1 });
    expect(summary.results[0]?.grant).toEqual({ status: "complete", missing: [] });
    expect(deps.readGrantRoleKeys).not.toHaveBeenCalled();
    expect(deps.ensureGrant).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(logs.some((line) => line.includes("tenant owns the project"))).toBe(true);
  });

  it("skips the grant truth-up for an owner tenant during --initial-only conversion", async () => {
    const { deps, calls } = initialDeps({
      readProjectOwnerOrgId: vi.fn(async () => "org-alpha"),
      readGrantRoleKeys: vi.fn(async () => {
        throw new Error("owner tenant must not read a project grant");
      }),
    });
    const summary = await runRepairFirstAdmins(
      { apply: true, grantsOnly: false, initialOnly: true },
      deps,
    );
    expect(summary).toMatchObject({ converted: 1, failures: 0, grantsChanged: 0 });
    expect(summary.results[0]?.grant).toEqual({ status: "skipped", missing: [] });
    expect(calls).not.toContain("ensureGrant");
    expect(deps.recordRepairAudit).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true, grantChanged: false, grantAdded: [] }),
    );
  });
});
