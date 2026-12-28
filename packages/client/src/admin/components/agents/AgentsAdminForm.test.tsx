// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { ADMIN_STATE } from "../../../core/admin-state";
import { AgentsAdminForm } from "./AgentsAdminForm";
import type { AgentsAdminLabels } from "./agents-admin-labels";

/**
 * R1 (review round 2): the agents panel kept its **own** `/session` read in a mount effect, in addition to the route
 * state the wrapper reads. A failed read therefore emptied the ownership set and rendered
 * "Run history requires store admin or ownership…" — AUTH-03 one level down — and doubled the request per mount.
 *
 * One session read. Unavailable → the shared "We couldn't check your access." + Retry, never the ownership message.
 * The task list still stays hidden: ownership scoping needs a verified identity, it just must not lie about why.
 */

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  routes: [] as Array<{ path: string }>,
  reads: [] as Array<{
    resolve: (status: AuthSessionStatus) => void;
    reject: (e: unknown) => void;
  }>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: async () => undefined }),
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

vi.mock("../../../auth/document-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/document-scope")>();
  return { ...actual, fetchScopeCollections: async () => ({ items: [], nextCursor: null }) };
});

vi.mock("../../../platform/admin-manifest", () => ({
  useAdminManifest: () => ({
    status: "ready",
    manifest: { routes: hoisted.routes },
    error: null,
  }),
}));

const LABELS = {
  unknownUserLabel: "Unknown user",
  title: "Agents",
  description: null,
  loadingLabel: "Loading agents…",
  forbiddenLabel: "Agents require the content draft or agent manager role.",
  tasksSectionTitle: "Tasks",
  tasksSectionDescription: "Agent runs and their review state.",
  tasksForbiddenLabel:
    "Run history requires store admin or ownership of the agent linked to the run.",
  emptyTasksMessage: "No agent tasks yet.",
  reviewPanelLinkLabel: "Needs review →",
  policyPanelLinkLabel: "Per-agent policy and kill switches →",
  reviewPanelHref: "/admin/settings/agents/review",
  policyPanelHref: "/admin/settings/agents/policy",
} as unknown as AgentsAdminLabels;

let container: HTMLDivElement;
let root: Root;

async function renderPanel(): Promise<void> {
  await act(async () => {
    root.render(<AgentsAdminForm props={LABELS} emit={() => {}} />);
  });
}

async function settleAll(status: AuthSessionStatus): Promise<void> {
  await act(async () => {
    for (const read of hoisted.reads) read.resolve(status);
    await Promise.resolve();
  });
}

async function failAll(): Promise<void> {
  await act(async () => {
    for (const read of hoisted.reads) read.reject(new Error("HTTP 503"));
    await Promise.resolve();
  });
}

/** A verified staff session that may open the agents panel (content draft) but not manage every agent. */
const DRAFTER: AuthSessionStatus = {
  userId: "user-1",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["editor"],
  permissions: ["content:draft_write"],
  email: "editor@example.com",
  displayName: "Ed Editor",
  avatarVisibility: "team",
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.setItem("noname:access_token", "lane-l58-token");
  // The shared `/session` snapshot is module state; every test starts from a fresh read.
  invalidateSessionSnapshot();
  hoisted.reads = [];
  hoisted.routes = [
    { path: "/admin/settings/agents" },
    { path: "/admin/settings/agents/review" },
    { path: "/admin/settings/agents/policy" },
  ];
  hoisted.state = {
    [ADMIN_STATE.agents.registry]: [],
    [ADMIN_STATE.agents.tasks]: [],
    [ADMIN_STATE.agents.loading]: false,
    [ADMIN_STATE.agents.error]: null,
    [ADMIN_STATE.agents.mintedToken]: null,
    [ADMIN_STATE.agents.mintedTokenExpiresAt]: null,
    [ADMIN_STATE.agentReview.counts]: {
      needsMyReview: 1,
      waitingOnSomeoneElse: 0,
      readyToApply: 1,
      actionable: 2,
    },
  };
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

describe("AgentsAdminForm session read", () => {
  it("issues exactly one session request when the panel mounts", async () => {
    await renderPanel();

    expect(hoisted.reads).toHaveLength(1);
  });

  it("renders the unverified notice, not the ownership role message, when the read fails", async () => {
    await renderPanel();
    await failAll();

    expect(container.textContent).toContain("We couldn't check your access.");
    expect(container.textContent).not.toContain(LABELS.tasksForbiddenLabel);
    // The task list stays hidden: ownership scoping needs a verified identity.
    expect(container.textContent).not.toContain(LABELS.emptyTasksMessage);
  });

  it("keeps the ownership message for a verified session that holds neither capability nor an agent", async () => {
    await renderPanel();
    await settleAll(DRAFTER);

    expect(container.textContent).toContain(LABELS.tasksForbiddenLabel);
    expect(container.textContent).not.toContain("We couldn't check your access.");
  });

  it("shows the Needs review landing entry with the actionable count resolved from the manifest", async () => {
    await renderPanel();
    await settleAll(DRAFTER);

    const reviewLink = [...container.querySelectorAll("a")].find((link) =>
      link.textContent?.includes("Needs review"),
    );
    expect(reviewLink?.getAttribute("href")).toBe("/admin/settings/agents/review");
    expect(reviewLink?.textContent).toContain("2");
    expect(
      [...container.querySelectorAll("a")].some((link) =>
        link.textContent?.includes("Per-agent policy"),
      ),
    ).toBe(true);
  });

  it("keeps the route-available landing link at zero even though the top bar hides at zero", async () => {
    hoisted.state[ADMIN_STATE.agentReview.counts] = {
      needsMyReview: 0,
      waitingOnSomeoneElse: 0,
      readyToApply: 0,
      actionable: 0,
    };
    await renderPanel();
    await settleAll(DRAFTER);

    const reviewLink = [...container.querySelectorAll("a")].find((link) =>
      link.textContent?.includes("Needs review"),
    );
    expect(reviewLink?.getAttribute("href")).toBe("/admin/settings/agents/review");
    expect(reviewLink?.textContent).toContain("0");
  });

  it("hides the review and policy links when the caller's manifest does not project those routes", async () => {
    hoisted.routes = [{ path: "/admin/settings/agents" }];
    await renderPanel();
    await settleAll(DRAFTER);

    expect(container.textContent).not.toContain("Needs review");
    expect(container.textContent).not.toContain("Per-agent policy");
  });
});
