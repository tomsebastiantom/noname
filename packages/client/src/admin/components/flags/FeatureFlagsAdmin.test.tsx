// @vitest-environment happy-dom
import { adminFlagsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { ADMIN_STATE } from "../../../core/admin-state";
import { fillLabelTemplate } from "../../../lib/label-template";
import { navigateApp } from "../../../platform/app-navigation";
import { FeatureFlagsAdmin } from "./FeatureFlagsAdmin";

/**
 * AUTH-03 / ADMIN-ACCESS §5.1, at the panel:
 *
 * The flags panel used to print its `forbiddenLabel` whenever the second, client-side session read failed — for a page
 * the edge had already projected in. The page must render (the server is the authority); only the write control is
 * gated, and an unverifiable session gets a retry, never a role message.
 *
 * The serving switch is pinned here too: every non-archived row has one switch that writes status only
 * (On = active, Off = inactive), archived flags have no switch, targeting/default/scope stay in the
 * explicit editor with the multivariate off value, and the detail editor renders the real definition,
 * evaluation result and history. The evaluation display is 1-based while the raw reason code stays
 * visible for audit fidelity.
 */

const hoisted = vi.hoisted(() => {
  const bindings: Array<{ action: string; params?: Record<string, unknown> }> = [];
  const reads: Array<{
    resolve: (status: AuthSessionStatus) => void;
    reject: (error: unknown) => void;
  }> = [];
  return {
    state: {} as Record<string, unknown>,
    bindings,
    reads,
    execute: vi.fn(async (binding: { action: string; params?: Record<string, unknown> }) => {
      bindings.push(binding);
    }),
  };
});

vi.mock("@json-render/react", () => ({
  useActions: () => ({
    execute: hoisted.execute,
  }),
  useStateValue: (path: string) => hoisted.state[path],
}));

vi.mock("../../../auth/team-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/team-users")>();
  return {
    ...actual,
    fetchAuthSessionStatus: () =>
      new Promise<AuthSessionStatus>((resolve, reject) => {
        hoisted.reads.push({ resolve, reject });
      }),
  };
});

const LABELS = (() => {
  const spec = adminFlagsSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "FeatureFlagsAdmin",
  );
  return (panel?.props ?? {}) as unknown as Parameters<typeof FeatureFlagsAdmin>[0]["props"];
})();

function label(key: keyof typeof LABELS): string {
  const value = (LABELS as Record<string, unknown>)[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`missing flat flag label: ${String(key)}`);
  }
  return value;
}

const GRANTED: AuthSessionStatus = {
  userId: "user-1",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["flags_manager"],
  permissions: ["flags:write"],
  email: "flags@example.com",
  displayName: "Flo Flags",
  avatarVisibility: "team",
  expiresAt: 1_800_000_000_000,
};

const VIEWER: AuthSessionStatus = { ...GRANTED, roles: [], permissions: [] };

const CREATED_AT = "2026-12-01T00:00:00.000Z";
const VARIANT_SCOPE = "00000000-0000-4000-8000-000000000001";
const SCHEMA_SCOPE = "00000000-0000-4000-8000-000000000002";

function flag(overrides: Record<string, unknown> = {}) {
  return {
    id: "flag-1",
    orgId: "org-1",
    key: "checkout_v2",
    type: "boolean",
    description: "New checkout",
    defaultValue: false,
    offValue: false,
    targeting: [{ priority: 0, condition: { type: "always" }, value: false }],
    status: "active",
    schemaId: null,
    variantId: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

const SIMPLE_FLAG = flag();

const TARGETED_FLAG = flag({
  id: "flag-2",
  key: "targeted_checkout",
  description: "Targeted checkout",
  targeting: [{ priority: 0, condition: { type: "audience", key: "recent_buyer" }, value: true }],
});

const MULTIVARIATE_FLAG = flag({
  id: "flag-3",
  key: "pricing_plan",
  type: "multivariate",
  description: "Pricing plan value",
  defaultValue: { plan: "pro" },
  offValue: { plan: "none" },
  targeting: [],
  variantId: VARIANT_SCOPE,
});

const DETAIL_FLAG = flag({
  id: "flag-detail",
  key: "new_checkout",
  description: "New checkout flow",
  defaultValue: false,
  targeting: [
    { priority: 0, condition: { type: "audience", key: "recent_buyer" }, value: true },
    {
      priority: 1,
      condition: { type: "percentage", percent: 25, seed: "cohort-a" },
      value: true,
    },
  ],
  variantId: VARIANT_SCOPE,
  schemaId: SCHEMA_SCOPE,
});

const DEFAULT_ONLY_FLAG = flag({
  id: "flag-default",
  key: "default_only",
  description: "Default only",
  targeting: [],
});

const INACTIVE_FLAG = flag({
  id: "flag-inactive",
  key: "inactive_flag",
  description: "Inactive flag",
  status: "inactive",
  targeting: [],
});

const ARCHIVED_FLAG = flag({
  id: "flag-archived",
  key: "archived_flag",
  description: "Archived flag",
  status: "archived",
  targeting: [{ priority: 0, condition: { type: "always" }, value: true }],
});

const LEGACY_FLAG = flag({
  id: "flag-legacy",
  key: "legacy_flag",
  description: "Legacy flag",
  targeting: [{ priority: 0, condition: { type: "segment", hash: "opaque" }, value: true }],
});

const EVALUATION_HISTORY = [
  {
    id: "eval-1",
    flagId: "flag-detail",
    orgId: "org-1",
    subjectKind: "account",
    value: true,
    matchedRule: 0,
    reason: "targeting_rule_0",
    schemaId: null,
    variantId: null,
    evaluatedAt: "2026-12-28T05:00:00.000Z",
  },
];

function baseState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [ADMIN_STATE.flags.flags]: [SIMPLE_FLAG],
    [ADMIN_STATE.flags.loading]: false,
    [ADMIN_STATE.flags.error]: null,
    [ADMIN_STATE.flags.total]: null,
    [ADMIN_STATE.flags.selectedId]: null,
    [ADMIN_STATE.flags.selected]: null,
    [ADMIN_STATE.flags.selectedLoading]: false,
    [ADMIN_STATE.flags.selectedError]: null,
    [ADMIN_STATE.flags.history]: [],
    [ADMIN_STATE.flags.historyNextCursor]: null,
    [ADMIN_STATE.flags.historyPageCursors]: [null],
    [ADMIN_STATE.flags.historyLoading]: false,
    [ADMIN_STATE.flags.historyError]: null,
    [ADMIN_STATE.flags.evaluation]: null,
    [ADMIN_STATE.flags.evaluationLoading]: false,
    [ADMIN_STATE.flags.evaluationError]: null,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

async function renderPanel(): Promise<void> {
  await act(async () => {
    root.render(<FeatureFlagsAdmin props={LABELS} emit={() => {}} />);
  });
}

async function settle(status: AuthSessionStatus): Promise<void> {
  await act(async () => {
    for (const read of hoisted.reads) read.resolve(status);
    await Promise.resolve();
  });
}

async function click(element: Element | null): Promise<void> {
  if (!element) throw new Error("expected interactive element was not rendered");
  await act(async () => {
    (element as HTMLElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function keydown(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit = {},
): Promise<void> {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
    await Promise.resolve();
  });
}

async function waitForUi(ms = 0): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement | null {
  return (
    [...scope.querySelectorAll("button")].find(
      (button) => (button.textContent ?? "").trim() === text,
    ) ?? null
  );
}

function rowByKey(key: string): HTMLLIElement | null {
  return (
    [...container.querySelectorAll("li")].find((row) => (row.textContent ?? "").includes(key)) ??
    null
  );
}

function historyRowByReason(reason: string): HTMLLIElement | null {
  return (
    [...container.querySelectorAll("li")].find((row) => (row.textContent ?? "").includes(reason)) ??
    null
  );
}

function servingSwitch(row: Element): HTMLInputElement | null {
  return row.querySelector<HTMLInputElement>('input[role="switch"]');
}

async function setInputValue(input: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const prototype =
      input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(
      new Event(input instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      }),
    );
  });
}

async function submitFlagEditor(): Promise<void> {
  const form = container.querySelector("form");
  if (!form) throw new Error("flag editor form was not rendered");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function fields() {
  const query = <T extends Element>(selector: string): T | null =>
    container.querySelector<T>(selector);
  return {
    description: query<HTMLInputElement>("#flag-description"),
    defaultValue: query<HTMLSelectElement>("#flag-default-value"),
    offValue: query<HTMLInputElement | HTMLSelectElement>("#flag-off-value"),
    variantScope: query<HTMLInputElement>("#flag-variant-scope"),
    schemaScope: query<HTMLInputElement>("#flag-schema-scope"),
  };
}

function writeScopeFieldset(): HTMLFieldSetElement | null {
  return container.querySelector("fieldset");
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, "", "/admin/settings/flags");
  document.cookie = "__Host-nn_csrf=lane-l133-token-csrf; Path=/; Secure";
  // The shared `/session` snapshot is module state; every test starts from a fresh read.
  invalidateSessionSnapshot();
  hoisted.bindings.length = 0;
  hoisted.reads.length = 0;
  hoisted.execute.mockClear();
  hoisted.state = baseState();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
  invalidateSessionSnapshot();
});

describe("FeatureFlagsAdmin read/write split", () => {
  it("renders the readable page and a retry when the session cannot be verified", async () => {
    await renderPanel();
    await act(async () => {
      for (const read of hoisted.reads) read.reject(new Error("HTTP 503"));
      await Promise.resolve();
    });

    // The page is in the document, so it renders.
    expect(container.textContent).toContain("checkout_v2");
    // The write surface says the truth about the failed read — not that a role is missing.
    expect(container.textContent).toContain("We couldn't check your access.");
    expect(writeScopeFieldset()?.disabled).toBe(true);
  });

  it("keeps the write control for a session holding the capability", async () => {
    await renderPanel();
    await settle(GRANTED);

    expect(writeScopeFieldset()?.disabled).toBe(false);
    expect(container.textContent).not.toContain("We couldn't check your access.");

    await click(servingSwitch(rowByKey(SIMPLE_FLAG.key)!));
    expect(hoisted.bindings).toContainEqual({
      action: "updateFlag",
      params: { flagId: "flag-1", status: "inactive" },
    });
  });

  it("renders the page read-only for a verified session without the capability", async () => {
    await renderPanel();
    await settle(VIEWER);

    expect(container.textContent).toContain("checkout_v2");
    expect(container.textContent).toContain("You can view this page but not change it.");
    expect(writeScopeFieldset()?.disabled).toBe(true);
  });
});

describe("serving switch model", () => {
  it("shows one serving switch on every non-archived flag, including targeted and non-boolean flags", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: [TARGETED_FLAG, MULTIVARIATE_FLAG],
    });
    await renderPanel();
    await settle(GRANTED);

    const targetedRow = rowByKey("targeted_checkout");
    const multivariateRow = rowByKey("pricing_plan");
    expect(targetedRow).not.toBeNull();
    expect(multivariateRow).not.toBeNull();

    for (const row of [targetedRow!, multivariateRow!]) {
      const control = servingSwitch(row);
      expect(control).not.toBeNull();
      expect(control?.checked).toBe(true);
      expect(control?.getAttribute("aria-label")).toContain(label("servingSwitchLabel"));
      expect(control?.getAttribute("aria-label")).toContain(
        row === targetedRow ? "targeted_checkout" : "pricing_plan",
      );
      expect(buttonByText(row, label("editLabel"))).not.toBeNull();
    }
  });

  it("turns a flag off by changing status only and leaves its default and targeting untouched", async () => {
    const simpleOn = flag({
      defaultValue: true,
      targeting: [{ priority: 0, condition: { type: "always" }, value: true }],
    });
    hoisted.state = baseState({ [ADMIN_STATE.flags.flags]: [simpleOn] });
    await renderPanel();
    await settle(GRANTED);

    const row = rowByKey("checkout_v2");
    expect(row).not.toBeNull();
    expect(servingSwitch(row!)?.checked).toBe(true);

    await click(servingSwitch(row!));
    expect(hoisted.bindings).toContainEqual({
      action: "updateFlag",
      params: { flagId: "flag-1", status: "inactive" },
    });
    const binding = hoisted.bindings.find((entry) => entry.action === "updateFlag");
    expect(binding?.params).not.toHaveProperty("defaultValue");
    expect(binding?.params).not.toHaveProperty("targeting");
    expect(hoisted.bindings.some((binding) => binding.action === "toggleBooleanFlag")).toBe(false);
  });

  it("turns an off flag on by changing status only", async () => {
    hoisted.state = baseState({ [ADMIN_STATE.flags.flags]: [INACTIVE_FLAG] });
    await renderPanel();
    await settle(GRANTED);

    const row = rowByKey("inactive_flag");
    expect(row).not.toBeNull();
    expect(servingSwitch(row!)?.checked).toBe(false);
    expect(row!.textContent).toContain(label("statusInactiveLabel"));
    await click(servingSwitch(row!));

    const binding = hoisted.bindings.find((entry) => entry.action === "updateFlag");
    expect(binding?.params).toEqual({ flagId: INACTIVE_FLAG.id, status: "active" });
  });

  it("shows no switch for archived rows and marks them not serving", async () => {
    hoisted.state = baseState({ [ADMIN_STATE.flags.flags]: [ARCHIVED_FLAG] });
    await renderPanel();
    await settle(GRANTED);

    const row = rowByKey("archived_flag");
    expect(row).not.toBeNull();
    expect(servingSwitch(row!)).toBeNull();
    expect(row!.textContent).toContain(label("statusArchivedLabel"));
    expect(row!.textContent).toContain(label("notServingLabel"));
    expect(buttonByText(row!, label("editLabel"))).not.toBeNull();
  });

  it("toggles a row with nothing selected without opening a detail", async () => {
    hoisted.state = baseState({ [ADMIN_STATE.flags.flags]: [DEFAULT_ONLY_FLAG] });
    await renderPanel();
    await settle(GRANTED);

    const row = rowByKey("default_only");
    expect(row).not.toBeNull();
    await click(servingSwitch(row!));

    const binding = hoisted.bindings.find((entry) => entry.action === "updateFlag");
    expect(binding?.params).toEqual({
      flagId: DEFAULT_ONLY_FLAG.id,
      status: "inactive",
    });
    expect(binding?.params).not.toHaveProperty("targeting");
    expect(binding?.params).not.toHaveProperty("defaultValue");
    expect(hoisted.bindings.some((entry) => entry.action === "loadFlagDetail")).toBe(false);
    expect(container.textContent).not.toContain(label("detailTitle"));
  });

  it("toggles another row while keeping the open flag's draft and history intact", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: [DETAIL_FLAG, DEFAULT_ONLY_FLAG],
      [ADMIN_STATE.flags.selectedId]: DETAIL_FLAG.id,
      [ADMIN_STATE.flags.selected]: DETAIL_FLAG,
      [ADMIN_STATE.flags.history]: EVALUATION_HISTORY,
    });
    await renderPanel();
    await settle(GRANTED);
    await setInputValue(
      container.querySelector<HTMLInputElement>("#flag-description")!,
      "Unsaved A draft",
    );
    const otherRow = rowByKey(DEFAULT_ONLY_FLAG.key);
    expect(otherRow).not.toBeNull();

    await click(servingSwitch(otherRow!));

    expect(hoisted.bindings).toContainEqual({
      action: "updateFlag",
      params: { flagId: DEFAULT_ONLY_FLAG.id, status: "inactive" },
    });
    expect(container.querySelector<HTMLInputElement>("#flag-description")?.value).toBe(
      "Unsaved A draft",
    );
    expect(historyRowByReason("targeting_rule_0")).not.toBeNull();
    expect(container.textContent).toContain(DETAIL_FLAG.key);
    expect(hoisted.bindings.some((entry) => entry.action === "loadFlagDetail")).toBe(false);
  });
});

describe("UX-FLAG-03 detail, explicit writes, evaluation and archive", () => {
  it("renders default, targeting, variants, and history in the detail editor", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: [DETAIL_FLAG],
      [ADMIN_STATE.flags.selectedId]: DETAIL_FLAG.id,
      [ADMIN_STATE.flags.selected]: DETAIL_FLAG,
      [ADMIN_STATE.flags.history]: EVALUATION_HISTORY,
    });
    await renderPanel();
    await settle(GRANTED);

    expect(container.textContent).toContain(label("detailTitle"));
    expect(container.textContent).toContain(DETAIL_FLAG.key);
    expect(container.textContent).toContain(label("descriptionLabel"));
    expect(container.textContent).toContain(DETAIL_FLAG.description);
    expect(container.textContent).toContain(label("defaultValueLabel"));
    expect(container.textContent).toContain(label("variantsTitle"));
    expect(container.textContent).toContain(label("historyTitle"));
    expect(container.textContent).toContain(label("matchedRuleLabel"));
    expect(container.textContent).toContain(label("reasonLabel"));
    expect(container.textContent).toContain("targeting_rule_0");
    expect(container.textContent).toContain(label("subjectAccountLabel"));
    expect(container.textContent).toContain(label("typeBooleanLabel"));

    const ruleLegends = [...container.querySelectorAll("fieldset > legend")].map((legend) =>
      (legend.textContent ?? "").trim(),
    );
    expect(ruleLegends).toEqual(
      expect.arrayContaining([
        fillLabelTemplate(label("ruleTitleTemplate"), { index: 1 }),
        fillLabelTemplate(label("ruleTitleTemplate"), { index: 2 }),
      ]),
    );
    const historyRow = historyRowByReason("targeting_rule_0");
    expect(historyRow).not.toBeNull();
    expect(historyRow?.textContent).toContain(
      fillLabelTemplate(label("matchedRuleTemplate"), { index: 1 }),
    );
    expect(historyRow?.textContent).toContain(
      fillLabelTemplate(label("reasonTargetingRuleTemplate"), { index: 1 }),
    );

    const rendered = fields();
    expect(rendered.description?.value).toBe(DETAIL_FLAG.description);
    expect(rendered.defaultValue?.value).toBe("false");
    expect(rendered.offValue?.value).toBe("false");
    expect(rendered.offValue).toBeInstanceOf(HTMLSelectElement);
    expect((rendered.offValue as HTMLSelectElement).disabled).toBe(true);
    expect(rendered.variantScope?.value).toBe(VARIANT_SCOPE);
    expect(rendered.schemaScope?.value).toBe(SCHEMA_SCOPE);

    const ruleZeroPriority = container.querySelector<HTMLInputElement>("#flag-rule-0-priority");
    const ruleZeroAudience = container.querySelector<HTMLInputElement>("#flag-rule-0-audience-key");
    const ruleZeroValue = container.querySelector<HTMLSelectElement>("#flag-rule-0-value");
    const ruleOnePriority = container.querySelector<HTMLInputElement>("#flag-rule-1-priority");
    const ruleOnePercentage = container.querySelector<HTMLInputElement>("#flag-rule-1-percentage");
    const ruleOneSeed = container.querySelector<HTMLInputElement>("#flag-rule-1-seed");
    expect(ruleZeroPriority?.value).toBe("0");
    expect(ruleZeroAudience?.value).toBe("recent_buyer");
    expect(ruleZeroValue?.value).toBe("true");
    expect(ruleOnePriority?.value).toBe("1");
    expect(ruleOnePercentage?.value).toBe("25");
    expect(ruleOneSeed?.value).toBe("cohort-a");
  });

  it("saves a non-boolean default and rules as the full explicit targeting", async () => {
    const multivalue = flag({
      id: "flag-multi",
      key: "pricing_plan",
      type: "multivariate",
      description: "Pricing plan value",
      defaultValue: "legacy",
      offValue: "legacy",
      targeting: [
        { priority: 0, condition: { type: "audience", key: "staff" }, value: "beta" },
        { priority: 1, condition: { type: "always" }, value: "stable" },
      ],
    });
    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: [multivalue],
      [ADMIN_STATE.flags.selectedId]: multivalue.id,
      [ADMIN_STATE.flags.selected]: multivalue,
    });
    await renderPanel();
    await settle(GRANTED);

    await setInputValue(
      container.querySelector<HTMLInputElement>("#flag-default-value")!,
      '"enterprise"',
    );
    await setInputValue(
      container.querySelector<HTMLInputElement>("#flag-rule-0-value")!,
      '"beta-v2"',
    );
    await submitFlagEditor();

    expect(hoisted.bindings).toContainEqual({
      action: "updateFlag",
      params: {
        flagId: "flag-multi",
        description: "Pricing plan value",
        defaultValue: "enterprise",
        offValue: "legacy",
        targeting: [
          { priority: 0, condition: { type: "audience", key: "staff" }, value: "beta-v2" },
          { priority: 1, condition: { type: "always" }, value: "stable" },
        ],
        schemaId: null,
        variantId: null,
      },
    });
  });

  it("edits a multivariate off value while keeping boolean off values fixed to Off", async () => {
    const multivalue = flag({
      id: "flag-multi-off",
      key: "pricing_plan_off",
      type: "multivariate",
      description: "Pricing plan off value",
      defaultValue: "legacy",
      offValue: "legacy",
      targeting: [],
    });
    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: [multivalue],
      [ADMIN_STATE.flags.selectedId]: multivalue.id,
      [ADMIN_STATE.flags.selected]: multivalue,
    });
    await renderPanel();
    await settle(GRANTED);

    const offValueInput = container.querySelector<HTMLInputElement>("#flag-off-value");
    expect(offValueInput).not.toBeNull();
    expect(offValueInput?.disabled).toBe(false);
    expect(offValueInput?.value).toBe('"legacy"');
    await setInputValue(offValueInput!, '"retired"');
    await submitFlagEditor();

    expect(hoisted.bindings).toContainEqual({
      action: "updateFlag",
      params: {
        flagId: "flag-multi-off",
        description: "Pricing plan off value",
        defaultValue: "legacy",
        offValue: "retired",
        targeting: [],
        schemaId: null,
        variantId: null,
      },
    });
  });

  it("previews for a subject without requesting an evaluation write", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.flags.selectedId]: SIMPLE_FLAG.id,
      [ADMIN_STATE.flags.selected]: SIMPLE_FLAG,
    });
    await renderPanel();
    await settle(GRANTED);

    await setInputValue(
      container.querySelector<HTMLInputElement>("#flag-preview-subject-key")!,
      "user-1",
    );
    await click(buttonByText(container, label("previewLabel")));
    expect(hoisted.bindings).toContainEqual({
      action: "previewFlag",
      params: { flagId: SIMPLE_FLAG.id, subjectKind: "account", subjectKey: "user-1" },
    });
    const evaluateIndex = hoisted.bindings.findIndex((entry) => entry.action === "previewFlag");
    const historyRefreshIndex = hoisted.bindings.findIndex(
      (entry) => entry.action === "loadFlagHistory",
    );
    // Preview is a read: it must not trigger the serving/evaluation-history flow.
    expect(evaluateIndex).toBeGreaterThanOrEqual(0);
    expect(historyRefreshIndex).toBe(-1);

    hoisted.state = baseState({
      [ADMIN_STATE.flags.selectedId]: SIMPLE_FLAG.id,
      [ADMIN_STATE.flags.selected]: SIMPLE_FLAG,
      [ADMIN_STATE.flags.evaluation]: {
        evaluation: {
          flagKey: SIMPLE_FLAG.key,
          flagId: SIMPLE_FLAG.id,
          value: true,
          matchedRule: 1,
          reason: "targeting_rule_1",
        },
        evaluatedRevision: 2,
        status: "active",
        wouldServe: true,
      },
    });
    await renderPanel();
    await settle(GRANTED);

    expect(container.textContent).toContain(label("matchedRuleLabel"));
    expect(container.textContent).toContain(
      fillLabelTemplate(label("matchedRuleTemplate"), { index: 2 }),
    );
    expect(container.textContent).toContain(label("reasonLabel"));
    expect(container.textContent).toContain(
      fillLabelTemplate(label("reasonTargetingRuleTemplate"), { index: 2 }),
    );
    expect(container.textContent).toContain("targeting_rule_1");
  });

  it("renders matchedRule as None / Rule 1 / Rule 2", async () => {
    const noRules = flag({ id: "flag-no-rules", key: "no_rules", targeting: [] });
    const cases = [
      {
        matchedRule: null,
        expected: label("noMatchedRuleLabel"),
        forbidden: fillLabelTemplate(label("matchedRuleTemplate"), { index: 1 }),
      },
      {
        matchedRule: 0,
        expected: fillLabelTemplate(label("matchedRuleTemplate"), { index: 1 }),
        forbidden: fillLabelTemplate(label("matchedRuleTemplate"), { index: 2 }),
      },
      {
        matchedRule: 1,
        expected: fillLabelTemplate(label("matchedRuleTemplate"), { index: 2 }),
        forbidden: fillLabelTemplate(label("matchedRuleTemplate"), { index: 1 }),
      },
    ] as const;

    for (const { matchedRule, expected, forbidden } of cases) {
      hoisted.state = baseState({
        [ADMIN_STATE.flags.flags]: [noRules],
        [ADMIN_STATE.flags.selectedId]: noRules.id,
        [ADMIN_STATE.flags.selected]: noRules,
        [ADMIN_STATE.flags.evaluation]: {
          evaluation: {
            flagKey: noRules.key,
            flagId: noRules.id,
            value: false,
            matchedRule,
            reason: "default_value",
          },
          evaluatedRevision: 1,
          status: "active",
          wouldServe: true,
        },
      });
      await renderPanel();
      await settle(GRANTED);
      expect(container.textContent).toContain(expected);
      expect(container.textContent).not.toContain(forbidden);
    }
  });

  it("blocks saving an unsupported legacy rule before calling the API", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: [LEGACY_FLAG],
      [ADMIN_STATE.flags.selectedId]: LEGACY_FLAG.id,
      [ADMIN_STATE.flags.selected]: LEGACY_FLAG,
    });
    await renderPanel();
    await settle(GRANTED);

    expect(container.textContent).toContain(label("conditionUnsupportedLabel"));
    expect(container.textContent).not.toContain("preserved as-is");
    await submitFlagEditor();
    expect(hoisted.bindings.some((entry) => entry.action === "updateFlag")).toBe(false);
    expect(container.textContent).toContain(label("legacyRuleBeforeSaveMessage"));
  });

  it("renders an archived flag read-only with disabled fields and no save or archive actions", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: [ARCHIVED_FLAG],
      [ADMIN_STATE.flags.selectedId]: ARCHIVED_FLAG.id,
      [ADMIN_STATE.flags.selected]: ARCHIVED_FLAG,
    });
    await renderPanel();
    await settle(GRANTED);

    expect(container.textContent).toContain(label("archivedNotice"));
    expect(container.textContent).toContain(label("statusArchivedLabel"));
    const editorFieldset = container.querySelector<HTMLFieldSetElement>("form > fieldset");
    expect(editorFieldset).not.toBeNull();
    expect(editorFieldset?.disabled).toBe(true);
    expect(buttonByText(container, label("saveLabel"))).toBeNull();
    expect(buttonByText(container, label("archiveLabel"))).toBeNull();
  });

  it("offers turning off instead of archive for an on flag", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.flags.selectedId]: SIMPLE_FLAG.id,
      [ADMIN_STATE.flags.selected]: SIMPLE_FLAG,
    });
    await renderPanel();
    await settle(GRANTED);

    expect(buttonByText(container, label("archiveLabel"))).toBeNull();
    await click(buttonByText(container, label("turnOffFlagLabel")));
    expect(hoisted.bindings).toContainEqual({
      action: "updateFlag",
      params: { flagId: SIMPLE_FLAG.id, status: "inactive" },
    });
  });

  it("requires confirmation before archiving and supports cancel", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.flags.selectedId]: INACTIVE_FLAG.id,
      [ADMIN_STATE.flags.selected]: INACTIVE_FLAG,
    });
    await renderPanel();
    await settle(GRANTED);

    await click(buttonByText(container, label("archiveLabel")));
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(hoisted.bindings.some((binding) => binding.action === "archiveFlag")).toBe(false);

    await click(buttonByText(dialog!, label("cancelLabel")));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(hoisted.bindings.some((binding) => binding.action === "archiveFlag")).toBe(false);

    await click(buttonByText(container, label("archiveLabel")));
    const confirmDialog = document.querySelector('[role="alertdialog"]');
    expect(confirmDialog).not.toBeNull();
    await click(buttonByText(confirmDialog!, label("confirmArchiveLabel")));

    expect(hoisted.bindings).toContainEqual({
      action: "archiveFlag",
      params: { flagId: INACTIVE_FLAG.id },
    });
  });

  it("moves focus into the archive dialog, traps Tab, makes the background inert, and restores focus on Escape", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.flags.selectedId]: INACTIVE_FLAG.id,
      [ADMIN_STATE.flags.selected]: INACTIVE_FLAG,
    });
    await renderPanel();
    await settle(GRANTED);

    const archiveButton = buttonByText(container, label("archiveLabel"));
    expect(archiveButton).not.toBeNull();
    await click(archiveButton);
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(container.hasAttribute("inert")).toBe(true);
    expect(container.getAttribute("aria-hidden")).toBe("true");
    const cancel = buttonByText(dialog!, label("cancelLabel"));
    const confirm = buttonByText(dialog!, label("confirmArchiveLabel"));
    expect(cancel).not.toBeNull();
    expect(confirm).not.toBeNull();
    expect(document.activeElement).toBe(cancel);

    confirm!.focus();
    await keydown(confirm!, "Tab");
    expect(document.activeElement).toBe(cancel);
    cancel!.focus();
    await keydown(cancel!, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(confirm);

    await keydown(confirm!, "Escape");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(container.hasAttribute("inert")).toBe(false);
    expect(container.getAttribute("aria-hidden")).toBeNull();
    expect(document.activeElement).toBe(archiveButton);
    expect(hoisted.bindings.some((entry) => entry.action === "archiveFlag")).toBe(false);
  });

  it("opens the detail and history through actions from Edit", async () => {
    await renderPanel();
    await settle(GRANTED);

    const row = rowByKey(SIMPLE_FLAG.key);
    expect(row).not.toBeNull();
    await click(buttonByText(row!, label("editLabel")));

    expect(hoisted.bindings).toContainEqual({
      action: "loadFlagDetail",
      params: { flagId: SIMPLE_FLAG.id },
    });
    expect(hoisted.bindings).toContainEqual({
      action: "loadFlagHistory",
      params: { flagId: SIMPLE_FLAG.id },
    });
  });
});

function listBindings() {
  return hoisted.bindings.filter((binding) => binding.action === "listFlags");
}

function manyFlags(count: number) {
  return Array.from({ length: count }, (_, index) =>
    flag({ id: `flag-page-${index}`, key: `page_flag_${index}` }),
  );
}

describe("flag list filters, URL state and paging", () => {
  it("restores q/status/type from the URL and starts the pager at page one", async () => {
    window.history.replaceState(
      null,
      "",
      "/admin/settings/flags?q=checkout&status=active&type=boolean&cursor=ignored&page=9",
    );

    await renderPanel();
    await settle(GRANTED);

    expect(listBindings()[0]?.params).toEqual({
      q: "checkout",
      status: "active",
      type: "boolean",
    });
    expect(container.querySelector<HTMLInputElement>("#flags-search")?.value).toBe("checkout");
    expect(container.querySelector<HTMLSelectElement>("#flags-status-filter")?.value).toBe(
      "active",
    );
    expect(container.querySelector<HTMLSelectElement>("#flags-type-filter")?.value).toBe("boolean");
    expect(window.location.search).not.toContain("cursor=");
    expect(window.location.search).not.toContain("page=");
  });

  it("debounces search, commits immediately on Enter, and writes the filter to the URL", async () => {
    await renderPanel();
    await settle(GRANTED);
    const input = container.querySelector<HTMLInputElement>("#flags-search")!;

    await setInputValue(input, "checkout");
    // Immediately after typing the debounce has not elapsed: the committed URL/pager are unchanged.
    expect(window.location.search).not.toContain("q=checkout");
    expect(listBindings().at(-1)?.params).toEqual({});

    // Poll for the committed state instead of racing the wall clock: the 300ms debounce can be
    // delivered late under full-suite CPU contention.
    await vi.waitFor(
      () => {
        expect(window.location.search).toContain("q=checkout");
        expect(listBindings().at(-1)?.params).toEqual({ q: "checkout" });
      },
      { timeout: 2_000 },
    );

    await setInputValue(input, "beta");
    await keydown(input, "Enter");
    await waitForUi();
    expect(window.location.search).toContain("q=beta");
    expect(listBindings().at(-1)?.params).toEqual({ q: "beta" });
  });

  it("does not let a pending debounce undo an external URL search change", async () => {
    await renderPanel();
    await settle(GRANTED);
    const input = container.querySelector<HTMLInputElement>("#flags-search")!;

    await setInputValue(input, "checkout");
    await waitForUi(50);
    await act(async () => {
      navigateApp("/admin/settings/flags?q=from-url", { replace: true });
    });
    await waitForUi(350);

    expect(window.location.search).toBe("?q=from-url");
    expect(input.value).toBe("from-url");
    expect(listBindings().at(-1)?.params).toEqual({ q: "from-url" });
  });

  it("writes status and type filters immediately and clears all filters", async () => {
    await renderPanel();
    await settle(GRANTED);

    await setInputValue(
      container.querySelector<HTMLSelectElement>("#flags-status-filter")!,
      "inactive",
    );
    await waitForUi();
    expect(window.location.search).toContain("status=inactive");
    expect(listBindings().at(-1)?.params).toEqual({ status: "inactive" });

    await setInputValue(
      container.querySelector<HTMLSelectElement>("#flags-type-filter")!,
      "multivariate",
    );
    await waitForUi();
    expect(window.location.search).toContain("type=multivariate");
    expect(listBindings().at(-1)?.params).toEqual({
      status: "inactive",
      type: "multivariate",
    });

    await click(buttonByText(container, label("clearFiltersLabel")));
    expect(window.location.search).toBe("");
    expect(listBindings().at(-1)?.params).toEqual({});
  });

  it("shows the exact total and page position with only First/Previous/Next and hides them on one page", async () => {
    const rows = manyFlags(50);
    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: rows,
      [ADMIN_STATE.flags.total]: 1000,
      [ADMIN_STATE.flags.nextCursor]: "next-1",
      [ADMIN_STATE.flags.pageCursors]: [null],
    });
    await renderPanel();
    await settle(GRANTED);

    expect(container.textContent).toContain(
      fillLabelTemplate(label("pageSummaryTemplate"), {
        start: "1",
        end: "50",
        total: "1,000",
        page: "1",
        pages: "20",
      }),
    );
    expect(buttonByText(container, label("firstPageLabel"))?.disabled).toBe(true);
    expect(buttonByText(container, label("previousLabel"))?.disabled).toBe(true);
    expect(buttonByText(container, label("nextLabel"))?.disabled).toBe(false);
    expect(buttonByText(container, "1")).toBeNull();

    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: rows,
      [ADMIN_STATE.flags.total]: 1000,
      [ADMIN_STATE.flags.nextCursor]: "next-2",
      [ADMIN_STATE.flags.pageCursors]: [null, "cursor-1"],
    });
    await renderPanel();
    await settle(GRANTED);
    expect(container.textContent).toContain(
      fillLabelTemplate(label("pageSummaryTemplate"), {
        start: "51",
        end: "100",
        total: "1,000",
        page: "2",
        pages: "20",
      }),
    );
    expect(buttonByText(container, label("firstPageLabel"))?.disabled).toBe(false);
    expect(buttonByText(container, label("previousLabel"))?.disabled).toBe(false);

    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: [SIMPLE_FLAG],
      [ADMIN_STATE.flags.total]: 1,
      [ADMIN_STATE.flags.nextCursor]: null,
      [ADMIN_STATE.flags.pageCursors]: [null],
    });
    await renderPanel();
    await settle(GRANTED);
    expect(container.textContent).not.toContain("Showing");
    expect(buttonByText(container, label("firstPageLabel"))).toBeNull();
  });

  it("shows off flags as Off and archived flags as not serving", async () => {
    const inactiveOn = flag({
      id: "flag-inactive-on",
      key: "inactive_on",
      status: "inactive",
      defaultValue: true,
      targeting: [],
    });
    const archivedOn = flag({
      id: "flag-archived-on",
      key: "archived_on",
      status: "archived",
      defaultValue: true,
      targeting: [],
    });
    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: [inactiveOn, archivedOn],
    });
    await renderPanel();
    await settle(GRANTED);

    const inactiveRow = rowByKey("inactive_on");
    expect(inactiveRow).not.toBeNull();
    expect(inactiveRow!.textContent).toContain(label("statusInactiveLabel"));
    expect(inactiveRow!.textContent).not.toContain(label("notServingLabel"));
    expect(inactiveRow!.textContent).not.toContain(label("onLabel"));
    expect(servingSwitch(inactiveRow!)?.checked).toBe(false);

    const archivedRow = rowByKey("archived_on");
    expect(archivedRow).not.toBeNull();
    expect(archivedRow!.textContent).toContain(label("notServingLabel"));
    expect(archivedRow!.textContent).not.toContain(label("onLabel"));
    expect(servingSwitch(archivedRow!)).toBeNull();
  });

  it("renders the no-feature-flags empty state without a Clear action", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: [],
      [ADMIN_STATE.flags.total]: 0,
    });
    await renderPanel();
    await settle(GRANTED);

    expect(container.textContent).toContain("No feature flags yet");
    expect(container.textContent).not.toContain(label("noMatchesLabel"));
    expect(buttonByText(container, label("clearFiltersLabel"))?.disabled).toBe(true);
  });

  it("renders the no-matches state with Clear when filters return nothing", async () => {
    window.history.replaceState(null, "", "/admin/settings/flags?q=missing");
    hoisted.state = baseState({
      [ADMIN_STATE.flags.flags]: [],
      [ADMIN_STATE.flags.total]: 0,
    });
    await renderPanel();
    await settle(GRANTED);

    expect(container.textContent).toContain("No flags match these filters");
    const clearButtons = [...container.querySelectorAll("button")].filter(
      (button) => (button.textContent ?? "").trim() === label("clearFiltersLabel"),
    );
    expect(clearButtons.length).toBeGreaterThanOrEqual(2);
  });
});
