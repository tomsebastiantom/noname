// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { AudiencesAdmin } from "./AudiencesAdmin";

type AudiencesProps = Parameters<typeof AudiencesAdmin>[0]["props"];

/**
 * P2 (review round 2): the audiences panel bound the wrapper to one `useAdminSession()` and its body to a second one, so
 * one mount issued two `/session` requests. One read now feeds both affordances (edit needs `tenant:manage`, the
 * aggregate metrics need `analytics:view`), and an unavailable read is shown as the shared notice instead of silently
 * hiding the metrics.
 */

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  dispatches: [] as Array<{ action: string; params?: Record<string, unknown> }>,
  reads: [] as Array<{
    resolve: (status: AuthSessionStatus) => void;
    reject: (e: unknown) => void;
  }>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({
    execute: async (binding: { action: string; params?: Record<string, unknown> }) => {
      hoisted.dispatches.push(binding);
    },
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

vi.mock("../../../documents/layout-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../documents/layout-entries")>();
  return {
    ...actual,
    listLayoutSummariesPage: async () => ({ items: [], nextCursor: null }),
  };
});

const LABELS = {
  title: "Audiences",
  description: null,
  loadingLabel: "Loading audiences…",
  forbiddenLabel: "Audiences require the tenant administrator role.",
  previousLabel: "Previous",
  nextLabel: "Next",
  versionsTitleTemplate: "{title} versions",
  versionLabelTemplate: "Version {version}",
  noRuleVersionsMessage: "No rule versions yet.",
  activeVersionLabel: "Active version",
} as unknown as AudiencesProps;

let container: HTMLDivElement;
let root: Root;

async function renderPanel(): Promise<void> {
  await act(async () => {
    root.render(<AudiencesAdmin props={LABELS} emit={() => {}} />);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.cookie = "__Host-nn_csrf=lane-l58-token-csrf; Path=/; Secure";
  // The shared `/session` snapshot is module state; every test starts from a fresh read.
  invalidateSessionSnapshot();
  hoisted.dispatches = [];
  hoisted.reads = [];
  hoisted.state = {};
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

describe("AudiencesAdmin session read", () => {
  it("issues exactly one session request for a mount", async () => {
    await renderPanel();

    expect(hoisted.reads).toHaveLength(1);
  });

  it("shows the unverified notice instead of a role message when the read fails", async () => {
    await renderPanel();
    await act(async () => {
      for (const read of hoisted.reads) read.reject(new Error("HTTP 503"));
      await Promise.resolve();
    });

    expect(container.textContent).toContain("We couldn't check your access.");
    expect(container.textContent).not.toContain(LABELS.forbiddenLabel);
  });
});

const DEFINITION = {
  id: "aud-1",
  orgId: "org-1",
  key: "recent_buyer",
  status: "active",
  activeVersion: 1,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
} as const;

const VERSION_ONE = {
  orgId: "org-1",
  audienceKey: "recent_buyer",
  version: 1,
  activityType: "order",
  activityVersion: 1,
  condition: { field: "orderCount", operator: "gte", value: 1 },
  action: "assign",
  expiry: { afterMs: 86_400_000 },
  status: "draft",
  createdBy: "user-1",
  createdAt: "2026-11-30T10:00:00.000Z",
  activatedAt: null,
} as const;

describe("AudiencesAdmin selected version history", () => {
  it("loads the selected definition's history paged and exposes Previous/Next", async () => {
    hoisted.state = {
      "/admin/audiences/definitions": [DEFINITION],
      "/admin/audiences/nextCursor": null,
      "/admin/audiences/pageCursors": [null],
      "/admin/audiences/loading": false,
      "/admin/audiences/error": null,
      "/admin/audiences/activityTypes": [],
      "/admin/audiences/versions": [VERSION_ONE],
      "/admin/audiences/versionsAudienceKey": "recent_buyer",
      "/admin/audiences/versionsNextCursor": "v2",
      "/admin/audiences/versionsPageCursors": [null, "v1"],
      "/admin/audiences/versionsLoading": false,
      "/admin/audiences/versionsError": null,
    };
    await renderPanel();

    // The definitions page alone never asks for any history.
    expect(hoisted.dispatches.some((entry) => entry.action === "loadAudienceVersions")).toBe(false);

    const select = container.querySelector("select");
    if (!select) throw new Error("the audience selector is missing");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
      setter?.call(select, "recent_buyer");
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });

    expect(hoisted.dispatches).toContainEqual({
      action: "loadAudienceVersions",
      params: { audienceKey: "recent_buyer" },
    });
    expect(container.textContent).toContain("Version 1");

    const enabledButton = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === label && !button.disabled,
      );
    await act(async () => {
      enabledButton("Next")?.click();
      enabledButton("Previous")?.click();
      await Promise.resolve();
    });
    expect(hoisted.dispatches).toContainEqual({ action: "nextAudienceVersionsPage" });
    expect(hoisted.dispatches).toContainEqual({ action: "previousAudienceVersionsPage" });
  });
});
