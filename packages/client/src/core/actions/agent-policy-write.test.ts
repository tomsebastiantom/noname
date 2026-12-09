import { resolveAction } from "@json-render/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  policyHasOverride,
  policyWriteFromForm,
} from "../../admin/components/agents/agent-policy-model";
import type { AgentBudgetStatus } from "../../auth/agents";
import { ADMIN_STATE } from "../admin-state";
import { agentReviewActions } from "./agent-review";

/**
 * The policy panel's write path (DEF-L37-1): Clear override reported success while the override survived, because the
 * panel expressed the removal as a `null` policy *param*.
 *
 * That param never reaches the handler: `@json-render/core`'s `resolveAction` resolves a `null` value to `undefined`
 * (null means "no value" in a state-bound prop) and `JSON.stringify` then omits the key, so the wire body was
 * `{"agentPolicies":{}}` — which the settings route's two-level merge correctly reads as "nothing to change". The
 * first case pins that mechanism; the rest pin the fix: the removal is a command whose params carry no nullable field,
 * it sends the documented `null` entry, and the table is then rebuilt from a server read rather than from the request.
 *
 * These are wire tests with `fetch` stubbed, like `forms-admin-write.test.ts`: the component cannot be rendered in this
 * package (no DOM, no `@json-render/react` provider), so the behaviours that broke live only exist at this boundary.
 */

const STATE = ADMIN_STATE.agentPolicy;

const SETTINGS_PATH = "/api/documents/tenant_settings/default";
const BUDGET_PATH = "/api/agents/budget";

/** The tenant settings document as the contract's response schema requires it. */
function settingsDoc(agentPolicies: Record<string, unknown> | null) {
  return {
    id: "settings-1",
    orgId: "org-1",
    slug: "yogastore",
    locales: ["en-US"],
    defaultLocale: "en-US",
    seo: {},
    integrations: {},
    auth: { providers: [], idpIds: {}, allowPassword: true },
    branding: {},
    extensions: [],
    publishableKey: null,
    agentPolicies,
  };
}

/** The budget read: the resolved map the guard enforces (L36), one entry per catalogue type that has a policy. */
function budget(agentPolicies: AgentBudgetStatus["agentPolicies"] = {}): AgentBudgetStatus {
  return {
    spend: 0,
    periodStart: new Date("2026-12-01T00:00:00.000Z"),
    state: "ok",
    policy: {
      runCeiling: 150_000,
      monthlyBudget: 5_000_000,
      warnAtPercent: 80,
      inflightOnExhaustion: "stop",
    },
    agentPolicies,
  };
}

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | undefined;
}

/**
 * Stub the three routes the action path touches.
 *
 * The PUT answers with the *stored* document the caller would have before the write (a server echo of the old state) on
 * purpose: if the action trusted the response, the panel would keep showing the override after a clear. Only a fresh
 * GET of `/api/documents/tenant_settings/default` answers with `after`, which is what the table must render.
 */
function stubWire(input: {
  stored: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call: Call = {
        url: String(url),
        method: (init.method ?? "GET").toUpperCase(),
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      let data: unknown;
      if (call.url === SETTINGS_PATH) {
        data = settingsDoc(call.method === "PUT" ? input.stored : input.after);
      } else if (call.url === BUDGET_PATH) {
        data = budget({});
      } else {
        return new Response(JSON.stringify({ error: `unexpected ${call.method} ${call.url}` }), {
          status: 404,
        });
      }
      return new Response(JSON.stringify({ data }), { status: 200 });
    }),
  );
  return calls;
}

function harness() {
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

beforeEach(() => {
  // apiHeaders() reads the browser session storage; give the node test environment one.
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("why a clear is a command (the DEF-L37-1 mechanism)", () => {
  it("a null param is resolved away before the handler runs, so it cannot reach the wire", () => {
    // The binding the panel used to dispatch. `policy` is gone by the time a handler sees `params`, and the JSON body
    // that the old `saveAgentPolicy` built from it carried no entry at all — the merge's "nothing to change" case.
    const resolved = resolveAction(
      { action: "saveAgentPolicy", params: { agentType: "automation", policy: null } },
      {},
    );
    expect(resolved.params).toEqual({ agentType: "automation" });
    expect(JSON.stringify({ agentPolicies: { automation: resolved.params.policy } })).toBe(
      '{"agentPolicies":{}}',
    );
  });
});

describe("clearAgentPolicy", () => {
  it("is a declared command, not a nullable policy parameter", () => {
    // On the parent this was undefined: the panel passed `policy: null` to saveAgentPolicy instead.
    expect(agentReviewActions.clearAgentPolicy).toBeTypeOf("function");
  });

  it("sends the documented null entry for that one type, and only that type", async () => {
    const calls = stubWire({
      stored: { automation: { runsPerMinute: 8 }, analyst: { monthlyBudget: 50_000 } },
      after: { analyst: { monthlyBudget: 50_000 } },
    });
    const { state, setState } = harness();

    await agentReviewActions.clearAgentPolicy({ agentType: "automation" }, setState);

    const put = calls.find((call) => call.method === "PUT");
    expect(put).toMatchObject({ method: "PUT", url: SETTINGS_PATH });
    // The removal shape: a `null` entry deletes the key in the settings merge; every other type survives.
    expect(put?.body).toEqual({ agentPolicies: { automation: null } });
    expect(state[STATE.storedPolicies]).toEqual({ analyst: { monthlyBudget: 50_000 } });
  });

  it("rebuilds the table from a server read, not from the write's response", async () => {
    // The PUT answers with the stored-before document; only the follow-up GET answers `{}`. A panel that trusted the
    // write (or its local form state) would keep the row Overridden.
    const calls = stubWire({ stored: { automation: { runsPerMinute: 8 } }, after: {} });
    const { state, setState } = harness();

    await agentReviewActions.clearAgentPolicy({ agentType: "automation" }, setState);

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `PUT ${SETTINGS_PATH}`,
      `GET ${SETTINGS_PATH}`,
      `GET ${BUDGET_PATH}`,
    ]);
    // The row falls back to Inherited: `policyHasOverride` is what the Override badge renders from, and the effective
    // numbers come from the budget read (here no resolved entry, i.e. the org policy).
    const stored = state[STATE.storedPolicies] as Record<string, { runsPerMinute?: number }>;
    expect(stored).toEqual({});
    expect(policyHasOverride(stored.automation)).toBe(false);
    expect(state[STATE.budget]).toMatchObject({ agentPolicies: {} });
  });

  it("still saves an override through saveAgentPolicy, which carries no null policy", async () => {
    const calls = stubWire({
      stored: { automation: { runsPerMinute: 8 } },
      after: { automation: { runsPerMinute: 8 } },
    });
    const { state, setState } = harness();

    await agentReviewActions.saveAgentPolicy(
      { agentType: "automation", policy: { runsPerMinute: 8 } },
      setState,
    );

    expect(calls[0]?.body).toEqual({ agentPolicies: { automation: { runsPerMinute: 8 } } });
    const stored = state[STATE.storedPolicies] as Record<string, { runsPerMinute?: number }>;
    expect(policyHasOverride(stored.automation)).toBe(true);
  });

  it("is what an all-blank Save dispatches, so the other door to a clear cannot no-op either", () => {
    // The panel routes the editor's values through this model; both doors reach `clearAgentPolicy`.
    expect(
      policyWriteFromForm({
        runCeiling: "",
        monthlyBudget: "",
        actionsPerRun: "",
        runsPerMinute: "",
      }),
    ).toEqual({ kind: "clear" });
  });
});
