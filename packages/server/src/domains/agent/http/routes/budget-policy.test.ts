import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { ORG_ID_KEY } from "../../../../platform/org";
import { registerAgentTaskRoutes } from "./tasks";

/**
 * `GET /api/agents/budget` publishes the **effective** per-agent policy (F4 §5.4), not the stored overrides.
 *
 * The console and the pre-enqueue guard must read the same numbers — that is the reason `spend.ts` exists at all. Before
 * F4 this route answered with the org policy only, so a per-agent cap the guard enforced would have been invisible to
 * the operator who has to act on it.
 */
const { requireActorPermissionMock } = vi.hoisted(() => ({
  requireActorPermissionMock: vi.fn(),
}));

vi.mock("../../../auth/http/middleware", () => ({
  requireActorPermission: requireActorPermissionMock,
}));

function app(deps: {
  budget: {
    policy: () => Promise<{
      runCeiling: number;
      monthlyBudget: number;
      warnAtPercent: number;
      inflightOnExhaustion: "stop" | "finish";
    }>;
    agentPolicies: () => Promise<Record<string, unknown>>;
  };
}) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerAgentTaskRoutes(routes, {
    service: {} as never,
    registryStorage: {} as never,
    taskStorage: {
      sumTokensSince: vi.fn(async () => 1_234),
    } as never,
    budget: deps.budget as never,
    now: () => new Date("2026-12-09T00:00:00.000Z"),
  });
  return routes;
}

describe("GET /api/agents/budget", () => {
  it("returns spend, the org policy and the effective policy for every catalogue type", async () => {
    requireActorPermissionMock.mockResolvedValue({
      type: "human",
      userId: "user-1",
      userToken: "token",
      orgId: "org-1",
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE, PERMISSIONS.AGENT_MANAGE],
      verticalPermissions: [],
    });
    const routes = app({
      budget: {
        policy: async () => ({
          runCeiling: 150_000,
          monthlyBudget: 5_000_000,
          warnAtPercent: 80,
          inflightOnExhaustion: "stop",
        }),
        agentPolicies: async () => ({
          analyst: {
            runCeiling: 150_000,
            monthlyBudget: 50_000,
            actionsPerRun: 24,
            runsPerMinute: 2,
          },
          ops: {
            runCeiling: 150_000,
            monthlyBudget: 5_000_000,
            actionsPerRun: 4,
            runsPerMinute: 6,
          },
        }),
      },
    });

    const response = await routes.request("/budget");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { spend: number; state: string; agentPolicies: Record<string, unknown> };
    };
    expect(body.data.spend).toBe(1_234);
    expect(body.data.state).toBe("ok");
    // The per-agent numbers the guard enforces, published so the console cannot disagree.
    expect(body.data.agentPolicies.analyst).toEqual({
      runCeiling: 150_000,
      monthlyBudget: 50_000,
      actionsPerRun: 24,
      runsPerMinute: 2,
    });
    expect(body.data.agentPolicies.ops).toBeDefined();
  });

  it("answers an empty map when the deployment does not wire per-agent policies", async () => {
    requireActorPermissionMock.mockResolvedValue({
      type: "human",
      userId: "user-1",
      userToken: "token",
      orgId: "org-1",
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
      verticalPermissions: [],
    });
    const routes = app({
      budget: {
        policy: async () => ({
          runCeiling: 150_000,
          monthlyBudget: 5_000_000,
          warnAtPercent: 80,
          inflightOnExhaustion: "stop",
        }),
        // No `agentPolicies` on the deps object: the route defaults to an empty map rather than omitting the field.
        agentPolicies: undefined as never,
      },
    });
    // `budget.agentPolicies` absent means the caller's budget deps do not provide it; the route must still parse.
    const response = await routes.request("/budget");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { agentPolicies: unknown } };
    expect(body.data.agentPolicies).toEqual({});
  });
});
