// @vitest-environment happy-dom
import type {
  AgentApprovalRequestDto,
  AgentAuthoritySummaryDto,
  AgentReviewQueueEntry,
  AgentRunReviewDto,
  AgentTaskDto,
} from "@noname/contracts";
import {
  adminAgentCreateSpec,
  adminAgentReviewSpec,
  adminAgentRunSpec,
  adminHomeSpec,
} from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { AgentCreateComposer } from "./AgentCreateComposer";
import { AgentLauncher } from "./AgentLauncher";
import { AgentReviewQueue } from "./AgentReviewQueue";
import { AgentRunWorkspace } from "./AgentRunWorkspace";

/**
 * RFC §9.5 states rendered from their server projections. The specs are the copy source, so a label drift in the
 * layout seed also fails these tests. The action handlers are mocked: their request shapes are covered by
 * `core/actions/agent-workspace.test.ts`.
 */
const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  execute: vi.fn(async () => undefined),
  set: vi.fn(),
  navigateApp: vi.fn(),
  resolvePageAddress: vi.fn(),
  listEnabledContentLocales: vi.fn(),
  savePreviewSession: vi.fn(),
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: hoisted.execute }),
  useStateValue: (path: string) => hoisted.state[path],
  useStateStore: () => ({ set: hoisted.set, get: () => hoisted.state }),
}));

vi.mock("../../../core/components/MountAction", () => ({
  useMountAction: () => undefined,
}));

vi.mock("../../../platform/admin-manifest", () => ({
  ADMIN_AGENT_RUN_ROUTE_PATH: "/admin/agents/runs/:runId",
  ADMIN_AGENT_REVIEW_PATH: "/admin/settings/agents/review",
  useAdminManifest: () => ({
    status: "ready",
    manifest: {
      routes: [
        { path: "/admin/settings/agents" },
        { path: "/admin/settings/agents/review" },
        { path: "/admin/agents/runs/:runId" },
      ],
    },
    error: null,
  }),
}));

vi.mock("../../../platform/app-navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/app-navigation")>();
  return { ...actual, navigateApp: hoisted.navigateApp };
});

vi.mock("../../../data/page-address", () => ({
  isReservedPageAddress: (path: string) =>
    path === "/admin" || path === "/login" || path === "/api" || path.startsWith("/api/"),
  resolvePageAddress: (...args: unknown[]) => hoisted.resolvePageAddress(...args),
}));

vi.mock("../../../documents/content-entries", () => ({
  listEnabledContentLocales: () => hoisted.listEnabledContentLocales(),
}));

vi.mock("../../../data/preview-session", () => ({
  savePreviewSession: (...args: unknown[]) => hoisted.savePreviewSession(...args),
}));

function specProps(spec: unknown, type: string): Record<string, unknown> {
  const elements = (spec as { elements: Record<string, { type?: string; props?: unknown }> })
    .elements;
  const element = Object.values(elements).find((candidate) => candidate.type === type);
  if (!element) throw new Error(`missing spec element ${type}`);
  return element.props as Record<string, unknown>;
}

const LAUNCHER_PROPS = specProps(adminHomeSpec, "AgentLauncher");
const CREATE_PROPS = specProps(adminAgentCreateSpec, "AgentCreateComposer");
const RUN_PROPS = specProps(adminAgentRunSpec, "AgentRunWorkspace");
const QUEUE_PROPS = specProps(adminAgentReviewSpec, "AgentReviewQueue");

const AUTHORITY: AgentAuthoritySummaryDto = {
  agentType: "site_builder",
  actor: { userId: "user-1", displayName: "Ada Admin", email: "ada@example.test" },
  allowedTools: ["readContentInventory", "generateLayoutDraft", "generateContentDraft"],
  canPropose: true,
  canApply: { layout: true, content: false },
  cannot: [{ kind: "content", reason: "requires content:draft_write" }],
};

const AGENT = {
  id: "agent-1",
  orgId: "org-1",
  slug: "org-1:site-builder",
  label: "Site builder",
  ownerUserId: "user-1",
  zitadelAgentUserId: null,
  allowedTools: ["generateLayoutDraft"],
  agentType: "site_builder",
  createdAt: "2026-12-21T00:00:00.000Z",
};

const ELIGIBILITY = {
  orgId: "org-1",
  userId: "user-1",
  agentType: "site_builder",
  channel: "worker",
  models: [
    {
      model: { providerId: "prov-openai", modelId: "gpt-a" },
      displayName: "GPT A",
      providerName: "OpenAI",
      providerKind: "openai_compatible" as const,
      funding: ["platform" as const],
      isDefault: true,
      credentialChoices: [],
    },
    {
      model: { providerId: "prov-openai", modelId: "gpt-b" },
      displayName: "GPT B",
      providerName: "OpenAI",
      providerKind: "openai_compatible" as const,
      funding: ["tenant" as const],
      isDefault: false,
      credentialChoices: [
        {
          credentialId: "cred-byok-1",
          providerId: "prov-openai",
          providerName: "OpenAI",
          label: "Key one",
          funding: "tenant" as const,
          last4: "1111",
          remainingMonthlyTokens: 900,
        },
        {
          credentialId: "cred-byok-2",
          providerId: "prov-openai",
          providerName: "OpenAI",
          label: "Key two",
          funding: "tenant" as const,
          last4: "2222",
          remainingMonthlyTokens: null,
        },
      ],
    },
  ],
  defaultModel: { providerId: "prov-openai", modelId: "gpt-a" },
  defaultCredentialId: null,
  fundingPreference: "platform" as const,
  blocked: null,
  defaultIssue: null,
};

const TASK: AgentTaskDto = {
  id: "run-1",
  orgId: "org-1",
  type: "orchestrate",
  status: "completed",
  prompt: "Build a landing page for a yoga studio.",
  input: {},
  output: null,
  error: null,
  model: null,
  providerId: null,
  credentialId: null,
  funding: null,
  tokens: null,
  heartbeatAt: null,
  usageBudgetState: null,
  killSwitch: null,
  registeredAgentId: "agent-1",
  createdBy: null,
  approvedBy: null,
  rejectedBy: null,
  createdAt: "2026-12-21T10:00:00.000Z",
  updatedAt: "2026-12-21T10:01:00.000Z",
};

type Draft = AgentRunReviewDto["drafts"][number];

function draft(overrides: Partial<Draft> = {}): Draft {
  return {
    id: "draft-1",
    kind: "layout",
    operation: "create",
    status: "draft",
    validated: true,
    summary: "Landing page",
    appliedRef: null,
    title: "Home",
    locale: "en-US",
    target: "home",
    applyPermission: "layout:draft_write",
    canApprove: true,
    canApply: true,
    createdAt: "2026-12-21T10:00:00.000Z",
    appliedBy: null,
    diff: {
      hasBase: false,
      baseHash: null,
      currentHash: null,
      drifted: false,
      entries: [{ path: "title", change: "added", before: undefined, after: "Home" }],
      truncated: false,
    },
    ...overrides,
  };
}

function review(overrides: Partial<AgentRunReviewDto> = {}): AgentRunReviewDto {
  return {
    run: { id: "run-1", status: "completed" },
    drafts: [draft()],
    canApplyAll: true,
    canPublishPage: false,
    canPreviewPage: false,
    review: {
      requested: false,
      requestId: null,
      status: null,
      requestedBy: null,
      requestedAt: null,
      note: null,
    },
    ...overrides,
  };
}

function approvalRequest(
  overrides: Partial<AgentApprovalRequestDto> = {},
): AgentApprovalRequestDto {
  return {
    id: "request-12345678",
    taskId: "run-1",
    runId: "run-1",
    status: "pending",
    createdAt: "2026-12-21T10:00:00.000Z",
    expiresAt: null,
    resolvedAt: null,
    items: [
      {
        id: "item-1",
        requestId: "request-12345678",
        tool: "patchLayoutDraft",
        toolCallId: "call_provider_1",
        argsHash: "sha256:abc",
        argsPreview: { templateName: "home" },
        effect: "live_write",
        decision: "pending",
        canDecide: true,
        reason: null,
        decidedBy: null,
        decidedAt: null,
      },
    ],
    canDecide: true,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

function render(element: React.ReactElement): void {
  act(() => {
    root.render(element);
  });
}

function button(name: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === name,
  );
  if (!found) throw new Error(`button not found: ${name}`);
  return found;
}

async function click(name: string): Promise<void> {
  await act(async () => {
    button(name).click();
    await Promise.resolve();
  });
}

async function setInputValue(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function setSelectValue(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    setter?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    // Flush one act tick first: composer effects (locale read, address suggestion/check) settle
    // inside act even when the predicate is already true on the first check.
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    });
    if (predicate()) return;
    if (Date.now() >= deadline) throw new Error("timed out waiting for the composer");
  }
}

function baseState(): Record<string, unknown> {
  return {
    [ADMIN_STATE.agentRun.task]: TASK,
    [ADMIN_STATE.agentRun.taskError]: null,
    [ADMIN_STATE.agentRun.approvals]: [],
    [ADMIN_STATE.agentRun.approvalsError]: null,
    [ADMIN_STATE.agentRun.review]: review(),
    [ADMIN_STATE.agentRun.reviewError]: null,
    [ADMIN_STATE.agentRun.loading]: false,
    [ADMIN_STATE.agentRun.error]: null,
  };
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.state = baseState();
  hoisted.execute.mockClear();
  hoisted.set.mockClear();
  hoisted.navigateApp.mockClear();
  hoisted.navigateApp.mockImplementation((path: string, options?: { replace?: boolean }) => {
    if (options?.replace) window.history.replaceState(null, "", path);
    else window.history.pushState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  hoisted.resolvePageAddress.mockReset();
  hoisted.resolvePageAddress.mockResolvedValue(null);
  hoisted.listEnabledContentLocales.mockReset();
  hoisted.listEnabledContentLocales.mockResolvedValue({
    locales: ["en-US"],
    defaultLocale: "en-US",
  });
  hoisted.savePreviewSession.mockReset();
  hoisted.savePreviewSession.mockResolvedValue(undefined);
  window.history.replaceState({}, "", "/admin/agents/runs/run-1");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.history.replaceState({}, "", "/");
});

describe("dashboard Start card", () => {
  function launcherState(overrides: Record<string, unknown> = {}): void {
    hoisted.state = {
      [ADMIN_STATE.agentLaunch.authority]: AUTHORITY,
      [ADMIN_STATE.agentLaunch.blockCode]: "none",
      [ADMIN_STATE.agentLaunch.serverReason]: null,
      [ADMIN_STATE.agentLaunch.loading]: false,
      [ADMIN_STATE.agentLaunch.error]: null,
      ...overrides,
    };
  }

  it("offers only the landing-page job and keeps authority and agent identity out of the dashboard card", () => {
    launcherState();
    render(<AgentLauncher props={LAUNCHER_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("Start");
    expect(container.textContent).not.toContain("Running as");
    expect(container.textContent).not.toContain("can read + propose drafts");
    expect(container.textContent).not.toContain("Site builder");
    const quick = Array.from(container.querySelectorAll("a")).find((link) =>
      link.textContent?.includes("Build a landing page"),
    );
    expect(quick?.getAttribute("href")).toBe("/admin/agents/create?agentType=site_builder");
    expect(container.textContent).not.toContain("Needs review");
    expect(container.textContent).not.toContain("Open the composer");
  });

  it("disables the start action with the server's exact reason when the user cannot propose", () => {
    launcherState({
      [ADMIN_STATE.agentLaunch.authority]: {
        ...AUTHORITY,
        allowedTools: [],
        canPropose: false,
        canApply: {},
        cannot: [
          { kind: "start", reason: "none of this agent's tools are within your permissions" },
        ],
      },
      [ADMIN_STATE.agentLaunch.blockCode]: "no_authority",
      [ADMIN_STATE.agentLaunch.serverReason]:
        "none of this agent's tools are within your permissions",
    });
    render(<AgentLauncher props={LAUNCHER_PROPS as never} emit={() => {}} />);

    expect(button("Build a landing page").disabled).toBe(true);
    expect(container.textContent).toContain(
      "Start is unavailable: none of this agent's tools are within your permissions",
    );
  });
});

describe("deep-link agent composer", () => {
  function composerState(overrides: Record<string, unknown> = {}): void {
    hoisted.state = {
      [ADMIN_STATE.agentCreate.agentType]: "site_builder",
      [ADMIN_STATE.agentCreate.authority]: AUTHORITY,
      [ADMIN_STATE.agentCreate.agent]: AGENT,
      [ADMIN_STATE.agentCreate.blockCode]: "none",
      [ADMIN_STATE.agentCreate.serverReason]: null,
      [ADMIN_STATE.agentCreate.loading]: false,
      [ADMIN_STATE.agentCreate.error]: null,
      [ADMIN_STATE.agentCreate.startedRunId]: null,
      [ADMIN_STATE.agentCreate.startedRequestReview]: false,
      [ADMIN_STATE.agentCreate.eligibility]: ELIGIBILITY,
      [ADMIN_STATE.agentCreate.eligibilityError]: null,
      ...overrides,
    };
  }

  it("shows every purpose instead of defaulting to the site builder when the URL has no agentType", () => {
    window.history.replaceState({}, "", "/admin/agents/create");
    composerState({ [ADMIN_STATE.agentCreate.agentType]: "" });
    render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain(String(CREATE_PROPS.chooserTitle));
    const purposes = Array.from(container.querySelectorAll("a[data-purpose]"));
    expect(purposes).toHaveLength(8);
    expect(purposes[0]?.getAttribute("data-purpose")).toBe("site_builder");
    expect(purposes[0]?.getAttribute("href")).toBe("/admin/agents/create?agentType=site_builder");
    expect(purposes.map((link) => link.getAttribute("data-purpose"))).toEqual(
      expect.arrayContaining([
        "automation",
        "audience",
        "migration",
        "localization",
        "ops",
        "analyst",
        "inbox_reply",
      ]),
    );
    expect(container.querySelector("#agent-create-prompt")).toBeNull();
    expect(container.textContent).toContain(String(CREATE_PROPS.chooserNote));
  });

  it("prefills the editable prompt from the deep link and has no per-tool checkboxes", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/agents/create?agentType=site_builder&prompt=Build+a+landing+page+for+a+yoga+studio.",
    );
    composerState();
    render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);

    const input = container.querySelector("#agent-create-prompt") as HTMLInputElement;
    const address = container.querySelector("#agent-create-page-address") as HTMLInputElement;
    expect(input.value).toBe("Build a landing page for a yoga studio.");
    expect(address.value).toBe("/yoga-studio");
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(container.textContent).not.toMatch(/generateLayoutDraft|patchLayoutDraft|nango_trigger/);
    expect(container.textContent).toContain("can read + propose drafts");
    expect(container.textContent).toContain("Site builder (site-builder)");
    expect(container.textContent).not.toContain("org-1:site-builder");
    await waitFor(() => !button("Start run").disabled);
    expect(button("Start run").disabled).toBe(false);
  });

  it("disables start with the server reason when no proposal is permitted", async () => {
    window.history.replaceState({}, "", "/admin/agents/create?agentType=site_builder");
    composerState({
      [ADMIN_STATE.agentCreate.authority]: {
        ...AUTHORITY,
        allowedTools: [],
        canPropose: false,
        canApply: {},
        cannot: [
          { kind: "start", reason: "none of this agent's tools are within your permissions" },
        ],
      },
      [ADMIN_STATE.agentCreate.agent]: null,
      [ADMIN_STATE.agentCreate.blockCode]: "no_authority",
      [ADMIN_STATE.agentCreate.serverReason]:
        "none of this agent's tools are within your permissions",
    });
    render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);
    await waitFor(() => container.textContent?.includes("English") ?? false);

    expect(button("Start run").disabled).toBe(true);
    expect(container.textContent).toContain(
      "Start is unavailable: none of this agent's tools are within your permissions",
    );
  });

  it("submits the run with the selected agent and mode", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/agents/create?agentType=site_builder&prompt=Build+a+landing+page+for+a+yoga+studio.",
    );
    composerState();
    render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);
    await waitFor(() => !button("Start run").disabled);

    const reviewMode = Array.from(container.querySelectorAll('input[type="radio"]')).find(
      (input) => (input as HTMLInputElement).value === "review",
    ) as HTMLInputElement;
    await act(async () => {
      reviewMode.click();
    });
    await click("Start run");

    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "startAgentRun",
      params: {
        agentType: "site_builder",
        registeredAgentId: "agent-1",
        prompt: "Build a landing page for a yoga studio.",
        mode: "review",
        pageAddress: { path: "/yoga-studio", locale: "en-US" },
        model: { providerId: "prov-openai", modelId: "gpt-a" },
      },
    });
  });

  it("shows a taken address and keeps start disabled", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/agents/create?agentType=site_builder&prompt=Build+a+landing+page+for+a+yoga+studio.",
    );
    hoisted.resolvePageAddress.mockResolvedValue({
      routeId: "route-1",
      path: "/yoga-studio",
      locale: "en-US",
      layoutRef: "home",
      contentRef: null,
    });
    composerState();
    render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);

    await waitFor(() => container.textContent?.includes("already has a page") ?? false);
    expect(button("Start run").disabled).toBe(true);
    expect(hoisted.resolvePageAddress).toHaveBeenCalledWith("/yoga-studio", "en-US");
  });

  it("lets the person override the suggestion and sends the canonical path", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/agents/create?agentType=site_builder&prompt=Build+a+landing+page+for+a+community+pottery+studio.",
    );
    composerState();
    render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);

    const address = container.querySelector("#agent-create-page-address") as HTMLInputElement;
    expect(address.value).toBe("/community-pottery-studio");
    await setInputValue(address, "pottery-studio");
    await waitFor(() => !button("Start run").disabled);
    await click("Start run");

    expect(hoisted.execute).toHaveBeenLastCalledWith({
      action: "startAgentRun",
      params: {
        agentType: "site_builder",
        registeredAgentId: "agent-1",
        prompt: "Build a landing page for a community pottery studio.",
        mode: "drafts",
        pageAddress: { path: "/pottery-studio", locale: "en-US" },
        model: { providerId: "prov-openai", modelId: "gpt-a" },
      },
    });
  });

  it("shows the model select and hides the credential select for a single eligible choice", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/agents/create?agentType=site_builder&prompt=Build+a+landing+page+for+a+yoga+studio.",
    );
    composerState();
    render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);
    await waitFor(() => !button("Start run").disabled);

    const model = container.querySelector("#agent-create-model") as HTMLSelectElement;
    expect(model).not.toBeNull();
    expect(model.value).toBe(JSON.stringify(["prov-openai", "gpt-a"]));
    expect(container.querySelector("#agent-create-credential")).toBeNull();
    expect(container.textContent).toContain("GPT A · OpenAI");
    expect(container.textContent).toContain("(default)");
    expect(container.textContent).not.toContain("cred-byok");
    expect(container.textContent).not.toContain("cred-plat");
  });

  it("shows labelled credential choices when more than one key is eligible and sends the chosen credentialId", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/agents/create?agentType=site_builder&prompt=Build+a+landing+page+for+a+yoga+studio.",
    );
    composerState({
      [ADMIN_STATE.agentCreate.eligibility]: {
        ...ELIGIBILITY,
        defaultModel: { providerId: "prov-openai", modelId: "gpt-b" },
        fundingPreference: "tenant" as const,
        defaultCredentialId: "cred-byok-1",
      },
    });
    render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);
    await waitFor(() => !button("Start run").disabled);

    const credential = container.querySelector("#agent-create-credential") as HTMLSelectElement;
    expect(credential).not.toBeNull();
    expect(credential.value).toBe("cred-byok-1");
    expect(credential.textContent).toContain(
      "OpenAI · Key one · Organization-funded (BYOK) · ••••1111 · remaining 900",
    );
    expect(credential.textContent).toContain("remaining unlimited");
    await setSelectValue(credential, "cred-byok-2");
    await click("Start run");

    expect(hoisted.execute).toHaveBeenLastCalledWith({
      action: "startAgentRun",
      params: expect.objectContaining({
        model: { providerId: "prov-openai", modelId: "gpt-b" },
        credentialId: "cred-byok-2",
      }),
    });
  });

  it("blocks start with the typed reason when no model is eligible", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/agents/create?agentType=site_builder&prompt=Build+a+landing+page+for+a+yoga+studio.",
    );
    composerState({
      [ADMIN_STATE.agentCreate.eligibility]: {
        ...ELIGIBILITY,
        models: [],
        defaultModel: null,
        fundingPreference: null,
        blocked: {
          code: "LLM_NO_ELIGIBLE_CREDENTIAL",
          message: "No eligible credential is configured",
        },
      },
    });
    render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);

    await waitFor(() => container.textContent?.includes("LLM_NO_ELIGIBLE_CREDENTIAL") ?? false);
    expect(button("Start run").disabled).toBe(true);
    expect(container.textContent).toContain(
      "Start is unavailable — LLM_NO_ELIGIBLE_CREDENTIAL: No eligible credential is configured",
    );
  });

  it("shows defaultIssue inline and starts only after an explicit model choice", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/agents/create?agentType=site_builder&prompt=Build+a+landing+page+for+a+yoga+studio.",
    );
    composerState({
      [ADMIN_STATE.agentCreate.eligibility]: {
        ...ELIGIBILITY,
        defaultIssue: {
          code: "LLM_PLATFORM_FALLBACK_DISABLED",
          message: "Platform fallback is disabled; pick a key explicitly",
        },
      },
    });
    render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);
    await waitFor(() => container.textContent?.includes("LLM_PLATFORM_FALLBACK_DISABLED") ?? false);

    expect(container.textContent).toContain(
      "Default model problem — LLM_PLATFORM_FALLBACK_DISABLED: Platform fallback is disabled; pick a key explicitly. Choose a model explicitly to continue.",
    );
    // The implicit default is broken: Start stays disabled until a model is chosen explicitly.
    expect(button("Start run").disabled).toBe(true);
    const model = container.querySelector("#agent-create-model") as HTMLSelectElement;
    await setSelectValue(model, JSON.stringify(["prov-openai", "gpt-b"]));
    await waitFor(() => !button("Start run").disabled);
    await click("Start run");
    expect(hoisted.execute).toHaveBeenLastCalledWith({
      action: "startAgentRun",
      params: expect.objectContaining({
        model: { providerId: "prov-openai", modelId: "gpt-b" },
        credentialId: "cred-byok-1",
      }),
    });
  });

  it("reports an invalid address and keeps start disabled", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/agents/create?agentType=site_builder&prompt=Build+a+landing+page+for+a+community+pottery+studio.",
    );
    composerState();
    render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);

    const address = container.querySelector("#agent-create-page-address") as HTMLInputElement;
    await setInputValue(address, "community pottery");

    expect(container.textContent).toContain("no spaces, query strings or fragments");
    expect(button("Start run").disabled).toBe(true);
  });

  it("keeps start disabled when the tenant locale cannot be loaded", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/agents/create?agentType=site_builder&prompt=Build+a+landing+page+for+a+yoga+studio.",
    );
    hoisted.listEnabledContentLocales.mockRejectedValue(new Error("settings unavailable"));
    composerState();
    render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);

    await waitFor(() => container.textContent?.includes("Could not check that address") ?? false);
    expect(button("Start run").disabled).toBe(true);
    expect(hoisted.resolvePageAddress).not.toHaveBeenCalled();
  });

  it("navigates to the run workspace on start and carries the review mode in the URL", async () => {
    window.history.replaceState({}, "", "/admin/agents/create?agentType=site_builder");
    composerState({
      [ADMIN_STATE.agentCreate.startedRunId]: "run-1",
      [ADMIN_STATE.agentCreate.startedRequestReview]: true,
    });
    await act(async () => {
      root.render(<AgentCreateComposer props={CREATE_PROPS as never} emit={() => {}} />);
      await Promise.resolve();
    });

    expect(hoisted.navigateApp).toHaveBeenCalledWith("/admin/agents/runs/run-1?requestReview=1");
    expect(hoisted.set).toHaveBeenCalledWith(ADMIN_STATE.agentCreate.startedRunId, null);
  });
});

describe("agent run workspace", () => {
  it("state 1/8: a permitted starter reviews two drafts, sees no effect approval, and bulk-applies both", async () => {
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.review]: review({
        drafts: [
          draft(),
          draft({
            id: "draft-2",
            kind: "content",
            applyPermission: "content:draft_write",
            title: "Hero copy",
            target: "home",
          }),
        ],
      }),
    };
    render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);

    expect(container.textContent).not.toContain("Effect approval");
    expect(container.textContent).toContain("You can apply: Layout ✓ · Content ✓");
    expect(button("Approve all & apply (2)").disabled).toBe(false);
    await click("Approve all & apply (2)");
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "applyAgentRunDrafts",
      params: { runId: "run-1", draftIds: ["draft-1", "draft-2"] },
    });
  });

  it("state 2: a proposal-only starter sees read-only review, disabled apply and Request review", async () => {
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.review]: review({
        drafts: [
          draft({
            canApprove: false,
            canApply: false,
            applyPermission: "layout:draft_write",
          }),
        ],
      }),
    };
    render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("You can apply: Layout ✗ (needs layout:draft_write)");
    expect(button("Approve all & apply").disabled).toBe(true);
    expect(container.textContent).toContain("Apply is disabled: requires layout:draft_write.");
    expect(button("Approve & apply").disabled).toBe(true);
    expect(button("Approve only").disabled).toBe(true);
    expect(button("Reject").disabled).toBe(true);
    expect(container.textContent).toContain("You cannot reject this draft.");
    await click("Request review");
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "requestAgentRunReview",
      params: { runId: "run-1", draftIds: ["draft-1"] },
    });
  });

  it("state 3: content applies while layout is disabled with its missing permission", async () => {
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.review]: review({
        drafts: [
          draft({ canApply: false, applyPermission: "layout:draft_write" }),
          draft({
            id: "draft-2",
            kind: "content",
            title: "Hero copy",
            applyPermission: "content:draft_write",
          }),
        ],
      }),
    };
    render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain(
      "You can apply: Layout ✗ (needs layout:draft_write) · Content ✓",
    );
    expect(container.textContent).toContain("Apply is disabled: requires layout:draft_write.");
    expect(button("Approve all & apply (1)").disabled).toBe(false);
    await click("Approve all & apply (1)");
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "applyAgentRunDrafts",
      params: { runId: "run-1", draftIds: ["draft-2"] },
    });
  });

  it("state 4: an admin with AGENT_MANAGE but no kind permission reviews but cannot apply", () => {
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.review]: review({
        drafts: [
          draft({
            canApply: false,
            applyPermission: "layout:draft_write",
          }),
          draft({
            id: "draft-2",
            kind: "content",
            title: "Hero copy",
            canApply: false,
            applyPermission: "content:draft_write",
          }),
        ],
      }),
    };
    render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("Apply is disabled: requires layout:draft_write.");
    expect(container.textContent).toContain("Apply is disabled: requires content:draft_write.");
    expect(button("Approve all & apply").disabled).toBe(true);
    expect(button("Approve only").disabled).toBe(false);
    expect(button("Reject").disabled).toBe(false);
    expect(button("Request review").disabled).toBe(false);
  });

  it("state 6: one grouped effect card; approve-all sends one request; a viewer without permission sees a disabled group", async () => {
    const approvals = [
      approvalRequest({
        items: [
          ...approvalRequest().items,
          {
            id: "item-2",
            requestId: "request-12345678",
            tool: "nango_trigger",
            toolCallId: "call_provider_2",
            argsHash: "sha256:def",
            argsPreview: { integrationId: "crm", action: "createLead" },
            effect: "external_effect",
            decision: "pending",
            canDecide: true,
            reason: null,
            decidedBy: null,
            decidedAt: null,
          },
        ],
        canDecide: true,
      }),
    ];
    hoisted.state = { ...baseState(), [ADMIN_STATE.agentRun.approvals]: approvals };
    render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("Effect approval");
    expect(container.textContent).toContain("Live write");
    expect(container.textContent).toContain("External action");
    expect(container.textContent).toContain("home");
    expect(container.textContent).toContain("crm");
    await click("Approve all");
    expect(hoisted.execute).toHaveBeenCalledTimes(1);
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "decideAgentApprovalRequest",
      params: { taskId: "run-1", requestId: "request-12345678", approveAll: true },
    });

    hoisted.execute.mockClear();
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.approvals]: [
        approvalRequest({
          items: [{ ...approvalRequest().items[0]!, canDecide: false }],
          canDecide: false,
        }),
      ],
    };
    act(() => root.unmount());
    root = createRoot(container);
    render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);

    expect(button("Approve all").disabled).toBe(true);
    expect(container.textContent).toContain(
      "You cannot decide this effect. A reviewer with the effect permission must decide it.",
    );
    expect(button("Request review").disabled).toBe(false);
  });

  it("state 6 mixed authority: per-call buttons follow each item, while approve-all and reject-all need every call", () => {
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.approvals]: [
        approvalRequest({
          canDecide: false,
          items: [
            { ...approvalRequest().items[0]!, canDecide: true },
            {
              id: "item-2",
              requestId: "request-12345678",
              tool: "nango_trigger",
              toolCallId: "call_provider_2",
              argsHash: "sha256:def",
              argsPreview: { integrationId: "crm" },
              effect: "external_effect",
              decision: "pending",
              canDecide: false,
              reason: null,
              decidedBy: null,
              decidedAt: null,
            },
          ],
        }),
      ],
    };
    render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);

    const approveHome = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Approve home"]',
    );
    const approveCrm = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Approve crm"]',
    );
    const rejectHome = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Reject home"]',
    );
    expect(approveHome?.disabled).toBe(false);
    expect(rejectHome?.disabled).toBe(false);
    expect(approveCrm?.disabled).toBe(true);
    expect(button("Approve all").disabled).toBe(true);
    expect(button("Reject all").disabled).toBe(true);
    expect(container.textContent).toContain(
      "Approve all / Reject all need a decision on every call. Use the per-call buttons for the calls you may decide, and request review for the rest.",
    );
    expect(container.textContent).not.toContain(
      "You cannot decide this effect. A reviewer with the effect permission must decide it.",
    );
  });

  it("state 7: an approved draft can still be applied singly through the batch boundary", async () => {
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.review]: review({
        drafts: [draft({ status: "approved", canApprove: false })],
      }),
    };
    render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);

    await click("Apply");
    expect(button("Reject").disabled).toBe(true);
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "applyAgentRunDrafts",
      params: { runId: "run-1", draftIds: ["draft-1"] },
    });
  });

  it("shows the requested-review state with the permission a reviewer needs", () => {
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.review]: review({
        drafts: [draft({ canApply: false, applyPermission: "layout:draft_write" })],
        review: {
          requested: true,
          requestId: "review-1",
          status: "open",
          requestedBy: {
            userId: "reviewer-2",
            displayName: "Rita Reviewer",
            email: "rita@example.test",
          },
          requestedAt: "2026-12-21T10:05:00.000Z",
          note: "Please check the hero copy",
        },
      }),
    };
    render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("Review requested");
    expect(container.textContent).toContain("Requested by Rita Reviewer");
    expect(container.textContent).not.toContain("Requested by reviewer-2");
    expect(container.textContent).toContain("Please check the hero copy");
    expect(container.textContent).toContain("Awaiting review by someone with layout:draft_write.");
    expect(container.querySelector("#agent-run-review-note")).toBeNull();
  });

  it("shows the requester's email when no display name was projected", () => {
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.review]: review({
        drafts: [draft({ canApply: false, applyPermission: "layout:draft_write" })],
        review: {
          requested: true,
          requestId: "review-1",
          status: "open",
          requestedBy: {
            userId: "reviewer-2",
            displayName: null,
            email: "rita@example.test",
          },
          requestedAt: "2026-12-21T10:05:00.000Z",
          note: null,
        },
      }),
    };
    render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("Requested by rita@example.test");
  });

  it("opens the review request once the run settles when the composer asked for review", async () => {
    window.history.replaceState({}, "", "/admin/agents/runs/run-1?requestReview=1");
    await act(async () => {
      root.render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "requestAgentRunReview",
      params: { runId: "run-1", draftIds: ["draft-1"] },
    });
    expect(window.location.search).toBe("");
  });

  it("surfaces a failed automatic review request and keeps the manual retry path", async () => {
    window.history.replaceState({}, "", "/admin/agents/runs/run-1?requestReview=1");
    hoisted.execute.mockRejectedValueOnce(new Error("HTTP 500"));
    await act(async () => {
      root.render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain(
      "Could not request review: HTTP 500. Use Request review to try again.",
    );
    expect(window.location.search).toBe("?requestReview=1");
    expect(button("Request review").disabled).toBe(false);
    await click("Request review");
    expect(hoisted.execute).toHaveBeenLastCalledWith({
      action: "requestAgentRunReview",
      params: { runId: "run-1", draftIds: ["draft-1"] },
    });
  });

  it("shows the page address and applied drafts, then publishes the page", async () => {
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.task]: {
        ...TASK,
        input: {
          pageAddress: { path: "/community-pottery-studio", locale: "en-US" },
        },
      },
      [ADMIN_STATE.agentRun.review]: review({
        drafts: [
          draft({
            id: "draft-1",
            kind: "layout",
            status: "applied",
            target: "community-pottery-studio",
          }),
          draft({ id: "draft-2", kind: "content", status: "applied", target: "product" }),
        ],
        canPublishPage: true,
      }),
    };
    render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("/community-pottery-studio");
    expect(container.textContent).toContain("What will go live");
    await waitFor(() => !button("Publish page").disabled);
    await click("Publish page");

    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "publishAgentPage",
      params: { runId: "run-1" },
    });
  });

  it("shows the published-page description instead of the private copy once the page is live (D-030)", async () => {
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.task]: {
        ...TASK,
        input: {
          pageAddress: { path: "/community-pottery-studio", locale: "en-US" },
        },
      },
      [ADMIN_STATE.agentRun.review]: review({
        drafts: [
          draft({
            id: "draft-1",
            kind: "layout",
            status: "applied",
            appliedRef: "layout-doc",
            target: "community-pottery-studio",
          }),
        ],
        canPublishPage: true,
      }),
    };
    hoisted.resolvePageAddress.mockResolvedValue({
      routeId: "route-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "community-pottery-studio",
      contentRef: null,
    });
    render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);

    await waitFor(
      () =>
        container.textContent?.includes("This page is published and visible at its address.") ??
        false,
    );
    expect(container.textContent).not.toContain("This page is private until you publish it.");
    expect(container.textContent).toContain("View live page");
    expect(button("Publish page").disabled).toBe(true);
  });

  it("opens a private editor preview of the applied page drafts", async () => {
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.task]: {
        ...TASK,
        input: {
          pageAddress: { path: "/community-pottery-studio", locale: "en-US" },
        },
      },
      [ADMIN_STATE.agentRun.review]: review({
        drafts: [
          draft({
            id: "draft-1",
            kind: "layout",
            status: "applied",
            appliedRef: "layout-doc",
            target: "community-pottery-studio",
          }),
          draft({
            id: "draft-2",
            kind: "content",
            status: "applied",
            appliedRef: "content-doc",
            target: "product",
          }),
        ],
        canPreviewPage: true,
      }),
    };
    const tab = {
      opener: null,
      location: { href: "" },
      close: vi.fn(),
    };
    const openSpy = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    try {
      await act(async () => {
        root.render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => !button("Preview").disabled);
      await act(async () => {
        button("Preview").click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(hoisted.savePreviewSession).toHaveBeenCalledWith({
        environment: "live",
        snapshotId: null,
        audienceKey: null,
        locale: "en-US",
        pageDraft: {
          runId: "run-1",
          path: "/community-pottery-studio",
          locale: "en-US",
          layoutRef: "community-pottery-studio",
          contentRef: "product:content-doc",
        },
      });
      await waitFor(() => tab.location.href === "/community-pottery-studio?edit=true");
      await waitFor(() => !button("Preview").disabled);
    } finally {
      openSpy.mockRestore();
    }
  });

  it("keeps page preview and publish disabled when an applied page draft is an update", async () => {
    hoisted.state = {
      ...baseState(),
      [ADMIN_STATE.agentRun.task]: {
        ...TASK,
        input: {
          pageAddress: { path: "/community-pottery-studio", locale: "en-US" },
        },
      },
      [ADMIN_STATE.agentRun.review]: review({
        drafts: [
          draft({
            id: "draft-1",
            kind: "layout",
            operation: "update",
            status: "applied",
            target: "layout-doc",
          }),
          draft({ id: "draft-2", kind: "content", status: "applied", target: "product" }),
        ],
        canPublishPage: true,
        canPreviewPage: true,
      }),
    };
    await act(async () => {
      root.render(<AgentRunWorkspace props={RUN_PROPS as never} emit={() => {}} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => container.textContent?.includes("What will go live"));

    expect(button("Preview").disabled).toBe(true);
    expect(button("Publish page").disabled).toBe(true);
    expect(container.textContent).toContain("This run is not ready to publish as a page yet.");
  });
});

describe("reviewer queue", () => {
  function queueEntry(overrides: Partial<AgentReviewQueueEntry> = {}): AgentReviewQueueEntry {
    return {
      id: "review-1",
      runId: "run-1",
      runStatus: "completed",
      requestedBy: { userId: "user-1", displayName: "Ada Admin", email: "ada@example.test" },
      requestedAt: "2026-12-21T10:00:00.000Z",
      note: "Please review",
      drafts: [draft()],
      canReview: true,
      canApplyAll: true,
      section: "needs_my_review",
      provenance: {
        agentId: "agent-1",
        agentName: "Site builder",
        agentType: "site_builder",
        model: "gpt-a",
        sources: ["doc-1"],
      },
      ...overrides,
    };
  }

  it("state 3/4: shows the requester and only bulk-applies the drafts the viewer may apply", async () => {
    hoisted.state = {
      [ADMIN_STATE.agentReview.reviews]: [
        queueEntry({
          canApplyAll: false,
          drafts: [
            draft({ canApply: false, applyPermission: "layout:draft_write" }),
            draft({
              id: "draft-2",
              kind: "content",
              title: "Hero copy",
              applyPermission: "content:draft_write",
            }),
          ],
        }),
      ],
      [ADMIN_STATE.agentReview.loading]: false,
      [ADMIN_STATE.agentReview.error]: null,
    };
    render(<AgentReviewQueue props={QUEUE_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("Review request");
    expect(container.textContent).toContain("Requested by Ada Admin");
    expect(container.textContent).not.toContain("Requested by user-1");
    expect(container.textContent).toContain("Please review");
    expect(container.textContent).toContain("You can review these drafts.");
    const openRun = Array.from(container.querySelectorAll("a")).find(
      (candidate) => candidate.textContent?.trim() === "Open run",
    );
    expect(openRun?.getAttribute("href")).toBe("/admin/agents/runs/run-1");
    await click("Approve all & apply (1)");
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "applyAgentRunDrafts",
      params: { runId: "run-1", draftIds: ["draft-2"] },
    });
  });

  it("shows the empty queue after a permission-filtered read", () => {
    hoisted.state = {
      [ADMIN_STATE.agentReview.reviews]: [],
      [ADMIN_STATE.agentReview.loading]: false,
      [ADMIN_STATE.agentReview.error]: null,
    };
    render(<AgentReviewQueue props={QUEUE_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("No drafts are waiting for you.");
  });

  it("uses neutral copy, never the raw id, when the requester has neither name nor email", () => {
    hoisted.state = {
      [ADMIN_STATE.agentReview.reviews]: [
        queueEntry({
          requestedBy: { userId: "user-1", displayName: null, email: null },
        }),
      ],
      [ADMIN_STATE.agentReview.loading]: false,
      [ADMIN_STATE.agentReview.error]: null,
    };
    render(<AgentReviewQueue props={QUEUE_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("Requested by Unknown user");
    expect(container.textContent).not.toContain("Requested by user-1");
  });

  it("shows the apply block when no draft in the request is applyable", () => {
    hoisted.state = {
      [ADMIN_STATE.agentReview.reviews]: [
        queueEntry({
          canApplyAll: false,
          drafts: [draft({ canApply: false, applyPermission: "layout:draft_write" })],
        }),
      ],
      [ADMIN_STATE.agentReview.loading]: false,
      [ADMIN_STATE.agentReview.error]: null,
    };
    render(<AgentReviewQueue props={QUEUE_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain(
      "You can review but not apply; a reviewer with the apply permission must apply them.",
    );
  });

  it("renders the three server sections and switches the selected preview without recomputing", async () => {
    hoisted.state = {
      ...hoisted.state,
      [ADMIN_STATE.agentReview.reviews]: [
        queueEntry({
          id: "review-needs",
          runId: "run-needs",
          section: "needs_my_review",
          drafts: [draft({ id: "draft-needs", title: "Needs copy" })],
        }),
        queueEntry({
          id: "review-waiting",
          runId: "run-waiting",
          section: "waiting_on_someone_else",
          canReview: false,
          canApplyAll: false,
          drafts: [
            draft({
              id: "draft-waiting",
              title: "Waiting copy",
              canApprove: false,
              canApply: false,
            }),
          ],
        }),
        queueEntry({
          id: "review-ready",
          runId: "run-ready",
          section: "ready_to_apply",
          drafts: [draft({ id: "draft-ready", title: "Ready copy", status: "approved" })],
        }),
      ],
      [ADMIN_STATE.agentReview.loading]: false,
      [ADMIN_STATE.agentReview.error]: null,
    };
    render(<AgentReviewQueue props={QUEUE_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("Needs my review");
    expect(container.textContent).toContain("Waiting on someone else");
    expect(container.textContent).toContain("Ready to apply");
    const selected = container.querySelector('nav button[aria-current="true"]');
    expect(selected?.textContent).toContain("Needs copy");
    const preview = container.querySelector('section[aria-label="Selected review request"]');
    expect(preview?.textContent).toContain("Needs copy");

    const waitingButton = [...container.querySelectorAll("nav button")].find((candidate) =>
      candidate.textContent?.includes("Waiting copy"),
    );
    await act(async () => {
      waitingButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector('nav button[aria-current="true"]')?.textContent).toContain(
      "Waiting copy",
    );
    const selectedPreview = container.querySelector(
      'section[aria-label="Selected review request"]',
    );
    expect(selectedPreview?.textContent).toContain("Waiting copy");
    expect(selectedPreview?.textContent).toContain("Waiting for someone with the permission");
    expect(selectedPreview?.textContent).not.toContain("Request changes");
  });

  it("opens the diff with the selected preview and shows provenance, generated time and a resolved applier", async () => {
    hoisted.state = {
      ...hoisted.state,
      [ADMIN_STATE.agentReview.reviews]: [
        queueEntry({
          drafts: [
            draft({
              appliedBy: {
                actorType: "human",
                actor: { userId: "user-2", displayName: "Applier Ann", email: null },
                at: "2026-12-21T10:05:00.000Z",
              },
            }),
          ],
          provenance: {
            agentId: "agent-1",
            agentName: "Site builder",
            agentType: "site_builder",
            model: "gpt-a",
            sources: ["doc-1", "doc-2"],
          },
        }),
      ],
      [ADMIN_STATE.agentReview.loading]: false,
      [ADMIN_STATE.agentReview.error]: null,
    };
    render(<AgentReviewQueue props={QUEUE_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("Provenance");
    expect(container.textContent).toContain("Site builder");
    expect(container.textContent).toContain("gpt-a");
    expect(container.textContent).toContain("doc-1, doc-2");
    expect(container.textContent).toContain("Generated");
    expect(container.textContent).toContain("Applied by");
    expect(container.textContent).toContain("Applier Ann");
    expect(container.textContent).not.toContain("Unknown user");
    expect(container.querySelector("details")?.hasAttribute("open")).toBe(true);
  });

  it("shows Not recorded for missing provenance and submits a permission-gated request changes note", async () => {
    hoisted.state = {
      ...hoisted.state,
      [ADMIN_STATE.agentReview.reviews]: [
        queueEntry({
          provenance: {
            agentId: null,
            agentName: null,
            agentType: null,
            model: null,
            sources: null,
          },
        }),
      ],
      [ADMIN_STATE.agentReview.loading]: false,
      [ADMIN_STATE.agentReview.error]: null,
    };
    render(<AgentReviewQueue props={QUEUE_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("Not recorded");
    await click("Request changes");
    const textarea = container.querySelector("textarea");
    expect(textarea).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "Tighten the opening paragraph.");
      textarea?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Send request");
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "requestAgentRunChanges",
      params: {
        runId: "run-1",
        draftIds: ["draft-1"],
        reason: "Tighten the opening paragraph.",
      },
    });
  });

  it("defaults the preview to Needs my review even when a newer waiting row sorts first", () => {
    hoisted.state = {
      ...hoisted.state,
      [ADMIN_STATE.agentReview.reviews]: [
        queueEntry({
          id: "review-waiting",
          runId: "run-waiting",
          section: "waiting_on_someone_else",
          canReview: false,
          canApplyAll: false,
          drafts: [
            draft({
              id: "draft-waiting",
              title: "Waiting copy",
              canApprove: false,
              canApply: false,
            }),
          ],
        }),
        queueEntry({
          id: "review-ready",
          runId: "run-ready",
          section: "ready_to_apply",
          drafts: [draft({ id: "draft-ready", title: "Ready copy", status: "approved" })],
        }),
        queueEntry({
          id: "review-needs",
          runId: "run-needs",
          section: "needs_my_review",
          drafts: [draft({ id: "draft-needs", title: "Needs copy" })],
        }),
      ],
      [ADMIN_STATE.agentReview.loading]: false,
      [ADMIN_STATE.agentReview.error]: null,
    };
    render(<AgentReviewQueue props={QUEUE_PROPS as never} emit={() => {}} />);

    expect(container.querySelector('nav button[aria-current="true"]')?.textContent).toContain(
      "Needs copy",
    );
    expect(
      container.querySelector('section[aria-label="Selected review request"]')?.textContent,
    ).toContain("Needs copy");
  });

  it("shows neutral agent copy instead of the raw agent id when no name resolves", () => {
    const rawAgentId = "99999999-9999-4999-8999-999999999999";
    hoisted.state = {
      ...hoisted.state,
      [ADMIN_STATE.agentReview.reviews]: [
        queueEntry({
          provenance: {
            agentId: rawAgentId,
            agentName: null,
            agentType: null,
            model: "gpt-a",
            sources: null,
          },
        }),
      ],
      [ADMIN_STATE.agentReview.loading]: false,
      [ADMIN_STATE.agentReview.error]: null,
    };
    render(<AgentReviewQueue props={QUEUE_PROPS as never} emit={() => {}} />);

    expect(container.textContent).toContain("Not recorded");
    expect(container.textContent).not.toContain(rawAgentId);
  });

  it("shows whole-queue section totals and walks pages through the shared pager actions", async () => {
    hoisted.state = {
      [ADMIN_STATE.agentReview.reviews]: [
        queueEntry({
          id: "review-page-2",
          drafts: [draft({ title: "Page two row" })],
        }),
      ],
      [ADMIN_STATE.agentReview.counts]: {
        needsMyReview: 51,
        waitingOnSomeoneElse: 2,
        readyToApply: 3,
        actionable: 54,
      },
      [ADMIN_STATE.agentReview.nextCursor]: "cursor-2",
      [ADMIN_STATE.agentReview.pageCursors]: [null, "cursor-1"],
      [ADMIN_STATE.agentReview.loading]: false,
      [ADMIN_STATE.agentReview.error]: null,
    };
    render(<AgentReviewQueue props={QUEUE_PROPS as never} emit={() => {}} />);

    const headings = Array.from(container.querySelectorAll("nav h3")).map(
      (heading) => heading.textContent,
    );
    expect(headings[0]).toContain("Needs my review");
    expect(headings[0]).toContain("51");
    expect(headings[1]).toContain("2");
    expect(headings[2]).toContain("3");

    expect(button("Previous").disabled).toBe(false);
    expect(button("Next").disabled).toBe(false);
    await click("Next");
    expect(hoisted.execute).toHaveBeenCalledWith({ action: "nextAgentReviewQueuePage" });
    await click("Previous");
    expect(hoisted.execute).toHaveBeenCalledWith({ action: "previousAgentReviewQueuePage" });
  });

  it("never substitutes page-local rows for missing whole-queue section counts", () => {
    hoisted.state = {
      [ADMIN_STATE.agentReview.reviews]: [
        queueEntry({ drafts: [draft({ title: "One visible row" })] }),
      ],
      [ADMIN_STATE.agentReview.counts]: undefined,
      [ADMIN_STATE.agentReview.nextCursor]: null,
      [ADMIN_STATE.agentReview.pageCursors]: [null],
      [ADMIN_STATE.agentReview.loading]: false,
      [ADMIN_STATE.agentReview.error]: null,
    };
    render(<AgentReviewQueue props={QUEUE_PROPS as never} emit={() => {}} />);

    const heading = container.querySelector("nav h3");
    expect(heading?.textContent).toContain("Needs my review");
    expect(heading?.textContent).not.toMatch(/\d/);
  });

  it("keeps Previous available when a later page has no rows left", async () => {
    hoisted.state = {
      [ADMIN_STATE.agentReview.reviews]: [],
      [ADMIN_STATE.agentReview.counts]: {
        needsMyReview: 0,
        waitingOnSomeoneElse: 0,
        readyToApply: 0,
        actionable: 0,
      },
      [ADMIN_STATE.agentReview.nextCursor]: null,
      [ADMIN_STATE.agentReview.pageCursors]: [null, "cursor-1"],
      [ADMIN_STATE.agentReview.loading]: false,
      [ADMIN_STATE.agentReview.error]: null,
    };
    render(<AgentReviewQueue props={QUEUE_PROPS as never} emit={() => {}} />);

    expect(button("Previous").disabled).toBe(false);
    expect(button("Next").disabled).toBe(true);
    await click("Previous");
    expect(hoisted.execute).toHaveBeenCalledWith({ action: "previousAgentReviewQueuePage" });
  });
});
