import { describe, expect, it } from "vitest";
import type { FlagRow } from "../../../data/flags";
import {
  buildFlagUpdate,
  canQuickToggle,
  draftFromFlag,
  flagValueSummary,
  newConditionDraft,
  quickToggleUpdate,
  type FlagDraft,
} from "./flags-model";

const SCOPE_ID = "00000000-0000-4000-8000-000000000001";

function flag(overrides: Partial<FlagRow> = {}): FlagRow {
  return {
    id: "flag-1",
    orgId: "org-1",
    key: "checkout_v2",
    type: "boolean",
    description: "New checkout",
    defaultValue: false,
    targeting: [{ priority: 0, condition: { type: "always" }, value: false }],
    status: "active",
    schemaId: null,
    variantId: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function draft(overrides: Partial<FlagDraft> = {}): FlagDraft {
  return {
    description: "Edited flag",
    defaultValue: { mode: "boolean", input: "true" },
    variantId: "",
    schemaId: "",
    rules: [],
    ...overrides,
  };
}

describe("quick toggle safety", () => {
  it("allows only an active simple boolean flag with no scope (default-only or one always rule)", () => {
    expect(canQuickToggle(flag())).toBe(true);
    expect(canQuickToggle(flag({ targeting: [] }))).toBe(true);
    expect(canQuickToggle(flag({ targeting: [], status: "inactive" }))).toBe(false);
    expect(
      canQuickToggle(
        flag({
          targeting: [
            { priority: 0, condition: { type: "always" }, value: false },
            { priority: 1, condition: { type: "audience", key: "staff" }, value: true },
          ],
        }),
      ),
    ).toBe(false);
    expect(
      canQuickToggle(
        flag({
          targeting: [{ priority: 0, condition: { type: "audience", key: "staff" }, value: true }],
        }),
      ),
    ).toBe(false);
    expect(canQuickToggle(flag({ type: "multivariate" }))).toBe(false);
    expect(canQuickToggle(flag({ variantId: SCOPE_ID }))).toBe(false);
    expect(canQuickToggle(flag({ schemaId: SCOPE_ID }))).toBe(false);
    expect(canQuickToggle(flag({ status: "archived" }))).toBe(false);
  });

  it("changes the default and its single always rule without replacing anything else", () => {
    expect(quickToggleUpdate(flag(), true)).toEqual({
      defaultValue: true,
      targeting: [{ priority: 0, condition: { type: "always" }, value: true }],
    });
    expect(quickToggleUpdate(flag({ targeting: [] }), true)).toEqual({ defaultValue: true });
  });
});

describe("flag value summary", () => {
  it("uses the default when no rule exists and the always value when one always rule exists", () => {
    expect(flagValueSummary(flag({ targeting: [], defaultValue: "fallback" }))).toEqual({
      kind: "value",
      value: "fallback",
    });
    expect(flagValueSummary(flag())).toEqual({ kind: "value", value: false });
  });

  it("reports targeted for audience, percentage, and multi-rule flags", () => {
    expect(
      flagValueSummary(
        flag({
          targeting: [{ priority: 0, condition: { type: "audience", key: "staff" }, value: true }],
        }),
      ),
    ).toEqual({ kind: "targeted" });
    expect(
      flagValueSummary(
        flag({
          targeting: [
            { priority: 0, condition: { type: "always" }, value: false },
            { priority: 1, condition: { type: "always" }, value: true },
          ],
        }),
      ),
    ).toEqual({ kind: "targeted" });
  });

  it("reports not serving for inactive and archived flags, which are not evaluated", () => {
    expect(
      flagValueSummary(
        flag({
          status: "inactive",
          defaultValue: "fallback",
          targeting: [{ priority: 0, condition: { type: "audience", key: "staff" }, value: true }],
        }),
      ),
    ).toEqual({ kind: "inactive" });
    expect(
      flagValueSummary(flag({ status: "archived", defaultValue: true, targeting: [] })),
    ).toEqual({ kind: "inactive" });
  });

  it("treats a scoped single-always flag as targeted because the evaluator may return scope_mismatch", () => {
    expect(flagValueSummary(flag({ variantId: SCOPE_ID }))).toEqual({ kind: "targeted" });
    expect(flagValueSummary(flag({ schemaId: SCOPE_ID }))).toEqual({ kind: "targeted" });
  });
});

describe("buildFlagUpdate", () => {
  it("sends every target rule with the edited default, sorted by priority", () => {
    const built = buildFlagUpdate(
      flag(),
      draft({
        rules: [
          {
            key: "c",
            priority: "2",
            condition: { type: "percentage", percent: "30", seed: "" },
            value: { mode: "boolean", input: "true" },
          },
          {
            key: "b",
            priority: "0",
            condition: { type: "audience", key: "staff" },
            value: { mode: "boolean", input: "false" },
          },
          {
            key: "c",
            priority: "1",
            condition: { type: "always" },
            value: { mode: "boolean", input: "true" },
          },
        ],
      }),
    );

    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.update).toEqual({
      description: "Edited flag",
      defaultValue: true,
      schemaId: null,
      variantId: null,
      targeting: [
        { priority: 0, condition: { type: "audience", key: "staff" }, value: false },
        { priority: 1, condition: { type: "always" }, value: true },
        { priority: 2, condition: { type: "percentage", percent: 30 }, value: true },
      ],
    });
  });

  it("writes non-boolean JSON defaults and rule values", () => {
    const built = buildFlagUpdate(
      flag({ type: "multivariate", defaultValue: "legacy", targeting: [] }),
      draft({
        defaultValue: { mode: "json", input: '"enterprise"' },
        rules: [
          {
            key: "a",
            priority: "0",
            condition: { type: "audience", key: "staff" },
            value: { mode: "json", input: '{"tier":"beta"}' },
          },
        ],
      }),
    );

    expect(built).toEqual({
      ok: true,
      update: {
        description: "Edited flag",
        defaultValue: "enterprise",
        schemaId: null,
        variantId: null,
        targeting: [
          {
            priority: 0,
            condition: { type: "audience", key: "staff" },
            value: { tier: "beta" },
          },
        ],
      },
    });
  });

  it("keeps condition types explicit, including groups, typed properties, and expressions", () => {
    const built = buildFlagUpdate(
      flag(),
      draft({
        rules: [
          {
            key: "a",
            priority: "0",
            condition: { type: "audience_group", keys: "staff, recent_buyer" },
            value: { mode: "boolean", input: "true" },
          },
          {
            key: "b",
            priority: "1",
            condition: {
              type: "property_match",
              property: "tier",
              operator: "in",
              value: '["gold","platinum"]',
            },
            value: { mode: "boolean", input: "false" },
          },
          {
            key: "c",
            priority: "2",
            condition: { type: "expression", expr: "region == 'ca'" },
            value: { mode: "boolean", input: "true" },
          },
        ],
      }),
    );

    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.update.targeting).toEqual([
      {
        priority: 0,
        condition: { type: "audience_group", keys: ["staff", "recent_buyer"] },
        value: true,
      },
      {
        priority: 1,
        condition: {
          type: "property_match",
          property: "tier",
          operator: "in",
          value: ["gold", "platinum"],
        },
        value: false,
      },
      {
        priority: 2,
        condition: { type: "expression", expr: "region == 'ca'" },
        value: true,
      },
    ]);
  });

  it("blocks a legacy unsupported condition before building an update", () => {
    const legacyFlag = flag({
      targeting: [{ priority: 0, condition: { type: "segment", hash: "opaque" }, value: true }],
    });

    expect(buildFlagUpdate(legacyFlag, draftFromFlag(legacyFlag))).toEqual({
      ok: false,
      error: "legacyRule",
    });
  });

  it("rejects invalid JSON, percentages, priorities, conditions, and scope ids", () => {
    expect(
      buildFlagUpdate(flag(), draft({ defaultValue: { mode: "json", input: "[not json" } })),
    ).toEqual({ ok: false, error: "invalidJsonValue" });
    expect(
      buildFlagUpdate(
        flag(),
        draft({
          rules: [
            {
              key: "a",
              priority: "0",
              condition: { type: "percentage", percent: "150", seed: "" },
              value: { mode: "boolean", input: "true" },
            },
          ],
        }),
      ),
    ).toEqual({ ok: false, error: "invalidPercentage" });
    expect(
      buildFlagUpdate(
        flag(),
        draft({
          rules: [
            {
              key: "a",
              priority: "1.5",
              condition: { type: "always" },
              value: { mode: "boolean", input: "true" },
            },
          ],
        }),
      ),
    ).toEqual({ ok: false, error: "invalidPriority" });
    expect(
      buildFlagUpdate(
        flag(),
        draft({
          rules: [
            {
              key: "a",
              priority: "0",
              condition: {
                type: "property_match",
                property: "tier",
                operator: "in",
                value: '"gold"',
              },
              value: { mode: "boolean", input: "true" },
            },
          ],
        }),
      ),
    ).toEqual({ ok: false, error: "invalidCondition" });
    expect(buildFlagUpdate(flag(), draft({ variantId: "not-a-uuid" }))).toEqual({
      ok: false,
      error: "invalidScopeId",
    });
  });
});

describe("draft initialization", () => {
  it("sorts rules by priority and chooses value editors by flag type", () => {
    const initialized = draftFromFlag(
      flag({
        targeting: [
          { priority: 2, condition: { type: "always" }, value: true },
          { priority: 0, condition: { type: "audience", key: "staff" }, value: false },
        ],
      }),
    );
    expect(initialized.rules.map((rule) => rule.priority)).toEqual(["0", "2"]);
    expect(initialized.defaultValue).toEqual({ mode: "boolean", input: "false" });
    expect(initialized.rules[0]?.value).toEqual({ mode: "boolean", input: "false" });

    const nonBoolean = draftFromFlag(
      flag({
        type: "multivariate",
        defaultValue: { plan: "pro" },
        targeting: [{ priority: 0, condition: { type: "always" }, value: { plan: "max" } }],
      }),
    );
    expect(nonBoolean.defaultValue).toEqual({
      mode: "json",
      input: '{"plan":"pro"}',
    });
    expect(nonBoolean.rules[0]?.value).toEqual({
      mode: "json",
      input: '{"plan":"max"}',
    });
    expect(newConditionDraft("property_match")).toEqual({
      type: "property_match",
      property: "",
      operator: "eq",
      value: "",
    });
  });
});
