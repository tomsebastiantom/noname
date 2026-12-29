// @vitest-environment happy-dom
import { adminAnalyticsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { ADMIN_STATE } from "../../../core/admin-state";
import { AnalyticsEventsAdmin } from "./AnalyticsEventsAdmin";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  bindings: [] as Array<{ action: string; params?: unknown }>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({
    execute: async (binding: { action: string; params?: unknown }) => {
      hoisted.bindings.push(binding);
    },
  }),
  useStateValue: (path: string) => hoisted.state[path],
}));

const GRANTED: AuthSessionStatus = {
  userId: "admin",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["admin"],
  permissions: ["analytics:view", "session:replay"],
  teamRole: "admin",
  email: "admin@example.com",
  displayName: "Ada Admin",
  avatarVisibility: "team",
};

vi.mock("../../../auth/admin-access", () => ({
  useAdminSession: () => ({ loading: false, session: GRANTED, retry: () => undefined }),
}));

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

function specProps(): Record<string, unknown> {
  const spec = adminAnalyticsSpec as {
    root: string;
    elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
  };
  const panel = Object.values(spec.elements).find(
    (element) => element.type === "AnalyticsEventsAdmin",
  );
  if (!panel?.props) throw new Error("the admin_analytics panel element has no props");
  return panel.props;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  hoisted.state = {
    [ADMIN_STATE.analytics.loading]: false,
    [ADMIN_STATE.analytics.events]: [],
    [ADMIN_STATE.analytics.summary]: null,
    [ADMIN_STATE.analytics.aggregations]: [],
    [ADMIN_STATE.analytics.sessionsLoading]: false,
    [ADMIN_STATE.analytics.timelineLoading]: false,
    [ADMIN_STATE.analytics.recentPeopleLoading]: false,
    [ADMIN_STATE.analytics.recentPeople]: [],
    [ADMIN_STATE.analytics.sessions]: [],
    [ADMIN_STATE.analytics.timelineEvents]: [],
  };
  hoisted.bindings = [];
  window.history.replaceState({}, "", "/admin/settings/analytics");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function renderPanel(): void {
  act(() => {
    root.render(<AnalyticsEventsAdmin props={specProps() as never} emit={() => undefined} />);
  });
}

function clickByText(text: string): void {
  const button = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!button) throw new Error(`button not found: ${text}`);
  act(() => {
    button.click();
  });
}

describe("AnalyticsEventsAdmin workspace", () => {
  it("lands on Overview & Events and loads the overview without a prior tab in the URL", () => {
    renderPanel();
    const tabs = container.querySelectorAll('[role="tab"]');
    expect(tabs[0]?.textContent).toBe("Overview & Events");
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("false");
    expect(hoisted.bindings.at(-1)?.action).toBe("loadAnalyticsAdmin");
    expect(hoisted.bindings.at(-1)?.params).toMatchObject({ tab: "events", pageSize: 50 });
  });

  it("switches to People & Journeys through the URL and loads the people view", () => {
    renderPanel();
    clickByText("People & Journeys");
    expect(window.location.search).toContain("tab=people");
    expect(hoisted.bindings.at(-1)?.action).toBe("loadAnalyticsAdmin");
    expect(hoisted.bindings.at(-1)?.params).toMatchObject({ tab: "people" });
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
      "People & Journeys",
    );
  });

  it("renders a selected session's timeline and links to its existing replay", () => {
    window.history.replaceState(
      {},
      "",
      `/admin/settings/analytics?tab=people&q=maria&session=${SESSION_ID}`,
    );
    hoisted.state = {
      ...hoisted.state,
      [ADMIN_STATE.analytics.sessions]: [
        {
          sessionId: SESSION_ID,
          firstTimestamp: "2026-12-07T10:00:00.000Z",
          lastTimestamp: "2026-12-07T10:05:00.000Z",
          eventCount: 2,
          userId: "maria",
          identifiedMidSession: false,
          hasRecording: true,
        },
      ],
      [ADMIN_STATE.analytics.person]: {
        userId: "maria",
        userEmail: "maria@example.com",
        userDisplayName: "Maria",
        firstSeen: "2026-12-01T00:00:00.000Z",
        lastSeen: "2026-12-07T10:05:00.000Z",
        sessionCount: 2,
        eventCount: 8,
      },
      [ADMIN_STATE.analytics.timelineEvents]: [
        {
          eventId: "event-1",
          orgId: "org-1",
          eventType: "page_view",
          eventSource: "frontend",
          timestamp: "2026-12-07T10:00:00.000Z",
          sessionId: SESSION_ID,
          schemaId: null,
          variantId: null,
          audienceKey: null,
          audienceDefinitionVersion: null,
          bindingId: null,
          bindingVersion: null,
          decisionId: null,
          pageKey: null,
          locale: null,
          userEmail: "maria@example.com",
          userDisplayName: "Maria",
          meta: { url: "https://shop.example/checkout" },
        },
      ],
    };
    renderPanel();
    expect(container.textContent).toContain("Maria");
    expect(container.textContent).toContain("Event timeline");
    expect(container.textContent).toContain("page_view");
    const link = Array.from(container.querySelectorAll("a")).find(
      (anchor) => anchor.textContent?.trim() === "Open recording",
    );
    expect(link?.getAttribute("href")).toBe(`/admin/settings/replay?session=${SESSION_ID}`);
    expect(hoisted.bindings.at(-1)?.action).toBe("loadAnalyticsAdmin");
    expect(hoisted.bindings.at(-1)?.params).toMatchObject({
      tab: "people",
      query: "maria",
      session: SESSION_ID,
    });
  });
});
