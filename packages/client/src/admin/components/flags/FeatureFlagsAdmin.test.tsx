// @vitest-environment happy-dom
import { adminFlagsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { ADMIN_STATE } from "../../../core/admin-state";
import { FeatureFlagsAdmin } from "./FeatureFlagsAdmin";

/**
 * AUTH-03 / ADMIN-ACCESS §5.1, at the panel:
 *
 * The flags panel used to print its `forbiddenLabel` whenever the second, client-side session read failed — for a page
 * the edge had already projected in. The page must render (the server is the authority); only the write control is
 * gated, and an unverifiable session gets a retry, never a role message.
 *
 * UX-FLAG-01/03 are pinned here too: the quick toggle is only a default change for a simple always boolean flag,
 * every other flag is edited explicitly with its complete targeting, and the detail editor renders the real
 * definition, evaluation result and history.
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

function quickToggles(row: Element): HTMLButtonElement[] {
  return [...row.querySelectorAll("button")].filter((button) => {
    const text = (button.textContent ?? "").trim();
    return /^Turn (on|off)$/i.test(text);
  });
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
    variantScope: query<HTMLInputElement>("#flag-variant-scope"),
    schemaScope: query<HTMLInputElement>("#flag-schema-scope"),
  };
}

function writeScopeFieldset(): HTMLFieldSetElement | null {
  return container.querySelector("fieldset");
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.setItem("noname:access_token", "lane-l133-token");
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

    await click(buttonByText(container, label("setDefaultOnLabel")));
    expect(hoisted.bindings).toContainEqual({
      action: "updateFlag",
      params: {
        flagId: "flag-1",
        defaultValue: true,
        targeting: [{ priority: 0, condition: { type: "always" }, value: true }],
      },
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

describe("UX-FLAG-01 quick-toggle scope", () => {
  it("shows no quick toggle for targeted or non-boolean flags and explains why", async () => {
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
      expect(quickToggles(row)).toEqual([]);
      expect(row.textContent).toContain(label("noQuickToggleHint"));
      expect(buttonByText(row, label("editLabel"))).not.toBeNull();
    }
  });

  it("labels the simple always-boolean quick toggle as a default change and keeps its targeting", async () => {
    const simpleOn = flag({
      defaultValue: true,
      targeting: [{ priority: 0, condition: { type: "always" }, value: true }],
    });
    hoisted.state = baseState({ [ADMIN_STATE.flags.flags]: [simpleOn] });
    await renderPanel();
    await settle(GRANTED);

    const row = rowByKey("checkout_v2");
    expect(row).not.toBeNull();
    expect(quickToggles(row!)).toEqual([]);
    expect(buttonByText(row!, label("setDefaultOnLabel"))).toBeNull();

    await click(buttonByText(row!, label("setDefaultOffLabel")));
    expect(hoisted.bindings).toContainEqual({
      action: "updateFlag",
      params: {
        flagId: "flag-1",
        defaultValue: false,
        targeting: [{ priority: 0, condition: { type: "always" }, value: false }],
      },
    });
    expect(hoisted.bindings.some((binding) => binding.action === "toggleBooleanFlag")).toBe(false);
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

    const rendered = fields();
    expect(rendered.description?.value).toBe(DETAIL_FLAG.description);
    expect(rendered.defaultValue?.value).toBe("false");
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
        targeting: [
          { priority: 0, condition: { type: "audience", key: "staff" }, value: "beta-v2" },
          { priority: 1, condition: { type: "always" }, value: "stable" },
        ],
        schemaId: null,
        variantId: null,
      },
    });
  });

  it("evaluates through the API and renders matchedRule and reason", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.flags.selectedId]: SIMPLE_FLAG.id,
      [ADMIN_STATE.flags.selected]: SIMPLE_FLAG,
    });
    await renderPanel();
    await settle(GRANTED);

    await click(buttonByText(container, label("evaluateLabel")));
    expect(hoisted.bindings).toContainEqual({
      action: "evaluateFlag",
      params: { flagKey: SIMPLE_FLAG.key },
    });

    hoisted.state = baseState({
      [ADMIN_STATE.flags.selectedId]: SIMPLE_FLAG.id,
      [ADMIN_STATE.flags.selected]: SIMPLE_FLAG,
      [ADMIN_STATE.flags.evaluation]: [
        {
          flagKey: SIMPLE_FLAG.key,
          flagId: SIMPLE_FLAG.id,
          value: true,
          matchedRule: 1,
          reason: "targeting_rule_1",
        },
      ],
    });
    await renderPanel();
    await settle(GRANTED);

    expect(container.textContent).toContain(label("matchedRuleLabel"));
    expect(container.textContent).toContain(label("reasonLabel"));
    expect(container.textContent).toContain("targeting_rule_1");
    expect(container.textContent).toContain("1");
  });

  it("requires confirmation before archiving and supports cancel", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.flags.selectedId]: SIMPLE_FLAG.id,
      [ADMIN_STATE.flags.selected]: SIMPLE_FLAG,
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
      params: { flagId: SIMPLE_FLAG.id },
    });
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
