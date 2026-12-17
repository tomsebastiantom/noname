import { ADMIN_ROUTE_PERMISSIONS, matchesPermissionRule, PERMISSIONS } from "@noname/auth";
import { audiencePerformanceSummarySchema } from "@noname/contracts";
import { audiencesAdminLabels as LABELS } from "@noname/layout-defaults";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RegisteredActivityType } from "../data/audiences";
import {
  createAudienceVersion,
  listActivityTypes,
  validateAudienceVersion,
} from "../data/audiences";
import {
  audienceListViewState,
  buildAudienceCondition,
  buildAudienceExpiry,
  buildExperienceBinding,
  canActivateAudienceVersion,
  formatAttributionWindowDays,
  isRegisteredPredicate,
} from "./audience-authoring";

const paidActivity: RegisteredActivityType = {
  type: "commerce.order.paid",
  version: 1,
  fields: {
    "order.status": { type: "string", operators: ["equals", "notEquals", "in", "exists"] },
    "order.total": { type: "number", operators: ["gt", "gte", "lt", "lte"] },
  },
};

describe("Audience admin surface", () => {
  it("guards audience authoring with TENANT_MANAGE and keeps metrics behind ANALYTICS_VIEW", () => {
    const tenantManager = {
      userId: "tenant-admin",
      permissions: [PERMISSIONS.TENANT_MANAGE],
      roles: [],
      requireMfaForAdmin: false,
      mfaEnrolled: true,
    };
    const analyst = {
      userId: "analyst",
      permissions: [PERMISSIONS.ANALYTICS_VIEW],
      roles: [],
      requireMfaForAdmin: false,
      mfaEnrolled: true,
    };
    // Rules come from the shared capability table (the server uses the same one to project the layout).
    const can = (perms: string[], routeId: "audiences" | "analytics") =>
      matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS[routeId], new Set(perms));
    expect(can(tenantManager.permissions, "audiences")).toBe(true);
    expect(can(analyst.permissions, "audiences")).toBe(false);
    expect(can(tenantManager.permissions, "analytics")).toBe(false);
    expect(can(analyst.permissions, "analytics")).toBe(true);
    // The audience route is a seeded manifest record; the code route table has no admin fallback.
    expect(ADMIN_ROUTE_PERMISSIONS.audiences).toBeDefined();
  });

  it("renders loading, empty and populated-list states distinctly", () => {
    expect(audienceListViewState(true, 0)).toBe("loading");
    expect(audienceListViewState(false, 0)).toBe("empty");
    expect(audienceListViewState(false, 2)).toBe("ready");
  });

  it("rejects unregistered fields and operators rather than authoring arbitrary expressions", () => {
    expect(isRegisteredPredicate(paidActivity, "order.status", "equals")).toBe(true);
    expect(isRegisteredPredicate(paidActivity, "customer.email", "equals")).toBe(false);
    expect(isRegisteredPredicate(paidActivity, "order.status", "regex")).toBe(false);
    expect(() =>
      buildAudienceCondition(
        {
          activity: paidActivity,
          field: "customer.email",
          operator: "equals",
          value: "x@y.test",
        },
        LABELS,
      ),
    ).toThrow(/registered activity field/);
    expect(() =>
      buildAudienceCondition(
        {
          activity: paidActivity,
          field: "order.status",
          operator: "regex",
          value: "paid",
        },
        LABELS,
      ),
    ).toThrow(/registered activity field/);
  });

  it("authors typed conditions, explicit membership action/expiry, and only activates validated drafts", () => {
    expect(
      buildAudienceCondition(
        {
          activity: paidActivity,
          field: "order.total",
          operator: "gte",
          value: "50.5",
        },
        LABELS,
      ),
    ).toEqual({
      field: "order.total",
      operator: "gte",
      value: 50.5,
    });
    expect(
      buildAudienceCondition(
        {
          activity: paidActivity,
          field: "order.status",
          operator: "in",
          value: "paid, refunded",
        },
        LABELS,
      ),
    ).toEqual({
      field: "order.status",
      operator: "in",
      value: ["paid", "refunded"],
    });
    expect(buildAudienceExpiry(30, LABELS)).toEqual({ afterMs: 30 * 24 * 60 * 60 * 1000 });
    expect(canActivateAudienceVersion("draft", false)).toBe(false);
    expect(canActivateAudienceVersion("draft", true)).toBe(true);
    expect(canActivateAudienceVersion("active", true)).toBe(false);
  });

  it("normalizes page scopes and creates finite event attribution bindings", () => {
    expect(
      buildExperienceBinding(
        {
          pageKey: " products//featured/ ",
          locale: "en-US",
          schemaId: "published-layout-id",
          variantId: "default",
          goalEvent: "commerce.order.refunded",
          attributionDays: 30,
          approvedGoalEvents: ["commerce.order.refunded"],
        },
        LABELS,
      ),
    ).toEqual({
      pageKey: "/products/featured",
      locale: "en-US",
      schemaId: "published-layout-id",
      variantId: "default",
      goalEvent: "commerce.order.refunded",
      attributionWindowDays: 30,
    });
    expect(() =>
      buildExperienceBinding(
        {
          pageKey: "/products",
          locale: "en-US",
          schemaId: "layout",
          variantId: "default",
          goalEvent: "commerce.order.refunded",
          attributionDays: 31,
          approvedGoalEvents: ["commerce.order.refunded"],
        },
        LABELS,
      ),
    ).toThrow(/1 and 30 days/);
    expect(() =>
      buildExperienceBinding(
        {
          pageKey: "/products/../account",
          locale: "",
          schemaId: "layout",
          variantId: "default",
          goalEvent: "commerce.order.refunded",
          attributionDays: 30,
          approvedGoalEvents: ["commerce.order.refunded"],
        },
        LABELS,
      ),
    ).toThrow(/normalized page/);
    expect(() =>
      buildExperienceBinding(
        {
          pageKey: "/products",
          locale: "",
          schemaId: "layout",
          variantId: "default",
          goalEvent: "made.up.event",
          attributionDays: 30,
          approvedGoalEvents: ["commerce.order.refunded"],
        },
        LABELS,
      ),
    ).toThrow(/approved registered outcome event/);
  });

  it("preserves fractional attribution days in the day-based binding contract", () => {
    const binding = buildExperienceBinding(
      {
        pageKey: "/products",
        locale: "",
        schemaId: "layout",
        variantId: "member",
        goalEvent: "commerce.order.paid",
        attributionDays: 2.5,
        approvedGoalEvents: ["commerce.order.paid"],
      },
      LABELS,
    );

    expect(binding.attributionWindowDays).toBe(2.5);
    expect(formatAttributionWindowDays(binding.attributionWindowDays)).toBe("2.5");
    expect(formatAttributionWindowDays(30)).toBe("30");
  });

  it("parses a well-formed aggregate summary (its invariants are tested with the contract)", () => {
    const summary = {
      audienceKey: "recent_buyer",
      from: "2026-11-01T00:00:00.000Z",
      to: "2026-11-30T00:00:00.000Z",
      rateLabel: "observational_not_causal",
      rateDenominator: "exposedAccountCount",
      minimumSampleSize: 10,
      bindings: [
        {
          audienceDefinitionVersion: 1,
          bindingId: "binding-1",
          bindingVersion: 1,
          sampleStatus: "available",
          servedDecisionCount: 120,
          renderedDecisionCount: 97,
          exposedAccountCount: 85,
          outcomeAccountCount: 12,
          outcomeRate: 12 / 85,
        },
      ],
    };

    // The schema replaced a hand-written guard that also re-implemented the server's suppression policy. What it checks is
    // the shape; the suppression invariants are the server's (and are tested there).
    expect(audiencePerformanceSummarySchema.safeParse(summary).success).toBe(true);
    expect(
      audiencePerformanceSummarySchema.safeParse({
        ...summary,
        bindings: [{ ...summary.bindings[0], sampleStatus: "device" }],
      }).success,
    ).toBe(false);
    expect(
      audiencePerformanceSummarySchema.safeParse({ ...summary, rateLabel: "causal" }).success,
    ).toBe(false);
    expect(
      audiencePerformanceSummarySchema.safeParse({
        ...summary,
        bindings: [{ ...summary.bindings[0], outcomeRate: "high" }],
      }).success,
    ).toBe(false);
  });
});

describe("Audience API client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses protected metadata, draft-version, and non-persistent validate endpoints", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    vi.stubGlobal("document", { cookie: "" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requests.push({ url, init });
        const payload = url.endsWith("/activity-types")
          ? { data: [paidActivity] }
          : url.endsWith("/validate")
            ? { data: { valid: true } }
            : {
                data: {
                  orgId: "org-1",
                  audienceKey: "recent_buyer",
                  version: 1,
                  activityType: "commerce.order.paid",
                  activityVersion: 1,
                  condition: { field: "order.status", operator: "equals", value: "paid" },
                  action: "assign",
                  expiry: { afterMs: 30 * 24 * 60 * 60 * 1000 },
                  status: "draft",
                  createdBy: "user-1",
                  createdAt: "2026-11-30T10:00:00.000Z",
                  activatedAt: null,
                },
              };
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    await expect(listActivityTypes()).resolves.toEqual([paidActivity]);
    await createAudienceVersion("recent_buyer", {
      activityType: "commerce.order.paid",
      activityVersion: 1,
      condition: { field: "order.status", operator: "equals", value: "paid" },
      action: "assign",
      expiry: { afterMs: 30 * 24 * 60 * 60 * 1000 },
    });
    await expect(validateAudienceVersion("recent_buyer", 1)).resolves.toEqual({ valid: true });

    expect(requests.map(({ url }) => url)).toEqual([
      "/api/audiences/activity-types",
      "/api/audiences/definitions/recent_buyer/versions",
      "/api/audiences/definitions/recent_buyer/versions/1/validate",
    ]);
    expect(JSON.parse(String(requests[1]?.init?.body))).toMatchObject({
      action: "assign",
      activityType: "commerce.order.paid",
    });
    expect(JSON.parse(String(requests[2]?.init?.body))).toEqual({});
  });
});
