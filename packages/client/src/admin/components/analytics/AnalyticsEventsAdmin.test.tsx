// @vitest-environment happy-dom
import { adminAnalyticsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { ADMIN_STATE } from "../../../core/admin-state";
import { analyticsEventsScopeKey, DEFAULT_ANALYTICS_VIEW } from "../../../lib/analytics-view";
import { AnalyticsEventsAdmin } from "./AnalyticsEventsAdmin";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  bindings: [] as Array<{ action: string; params?: unknown }>,
  session: {
    loading: false,
    session: null as AuthSessionStatus | null,
    retry: () => {
      hoisted.retryCalls += 1;
    },
  },
  retryCalls: 0,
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
  expiresAt: 1_800_000_000_000,
};

vi.mock("../../../auth/admin-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/admin-access")>();
  return { ...actual, useAdminSession: () => hoisted.session };
});

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const DEFAULT_EVENTS_SCOPE = analyticsEventsScopeKey({
  range: DEFAULT_ANALYTICS_VIEW.range,
  eventType: DEFAULT_ANALYTICS_VIEW.eventType,
  pageSize: DEFAULT_ANALYTICS_VIEW.pageSize,
  includeInternal: DEFAULT_ANALYTICS_VIEW.includeReplayChunks,
});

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
    [ADMIN_STATE.analytics.eventsScope]: DEFAULT_EVENTS_SCOPE,
    [ADMIN_STATE.analytics.events]: [],
    [ADMIN_STATE.analytics.summary]: null,
    [ADMIN_STATE.analytics.aggregations]: [],
    [ADMIN_STATE.analytics.sessionsLoading]: false,
    [ADMIN_STATE.analytics.timelineLoading]: false,
    [ADMIN_STATE.analytics.recentPeopleLoading]: false,
    [ADMIN_STATE.analytics.recentPeople]: [],
    [ADMIN_STATE.analytics.sessions]: [],
    [ADMIN_STATE.analytics.selectedSession]: null,
    [ADMIN_STATE.analytics.selectedSessionError]: null,
    [ADMIN_STATE.analytics.timelineEvents]: [],
  };
  hoisted.bindings = [];
  hoisted.session = {
    loading: false,
    session: GRANTED,
    retry: () => {
      hoisted.retryCalls += 1;
    },
  };
  hoisted.retryCalls = 0;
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

  it("renders one loading status for the Events tab instead of one notice per section", () => {
    hoisted.state = {
      ...hoisted.state,
      [ADMIN_STATE.analytics.loading]: true,
      [ADMIN_STATE.analytics.summary]: null,
      [ADMIN_STATE.analytics.aggregations]: [],
      [ADMIN_STATE.analytics.events]: [],
    };
    renderPanel();
    const notices = (container.textContent ?? "").match(/Loading analytics…/g) ?? [];
    expect(notices).toHaveLength(1);
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(container.querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);
    expect(container.textContent).not.toContain("Top events");
  });

  it("keeps retained events visible while a refresh runs after the overview failed", () => {
    hoisted.state = {
      ...hoisted.state,
      [ADMIN_STATE.analytics.loading]: true,
      [ADMIN_STATE.analytics.summary]: null,
      [ADMIN_STATE.analytics.aggregations]: [],
      [ADMIN_STATE.analytics.events]: [
        {
          eventId: "event-1",
          orgId: "org-1",
          eventType: "page_view",
          eventSource: "frontend",
          timestamp: "2026-12-07T10:00:00.000Z",
          sessionId: null,
          schemaId: null,
          variantId: null,
          audienceKey: null,
          audienceDefinitionVersion: null,
          bindingId: null,
          bindingVersion: null,
          decisionId: null,
          pageKey: null,
          locale: null,
          userEmail: null,
          userDisplayName: null,
          meta: {},
        },
      ],
    };
    renderPanel();
    expect(container.textContent).not.toContain("Loading analytics…");
    expect(container.textContent).toContain("Top events");
    expect(container.textContent).toContain("page_view");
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
      [ADMIN_STATE.analytics.selectedSession]: {
        sessionId: SESSION_ID,
        firstTimestamp: "2026-12-07T10:00:00.000Z",
        lastTimestamp: "2026-12-07T10:05:00.000Z",
        eventCount: 2,
        userId: "maria",
        identifiedMidSession: false,
        hasRecording: true,
      },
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
    const href = link?.getAttribute("href");
    expect(href).toContain("/admin/settings/sessions?");
    expect(href).toContain(`session=${SESSION_ID}`);
    expect(href).toContain("tab=replay");
    expect(href).toContain("from=");
    expect(href).toContain("to=");
    expect(hoisted.bindings.at(-1)?.action).toBe("loadAnalyticsAdmin");
    expect(hoisted.bindings.at(-1)?.params).toMatchObject({
      tab: "people",
      query: "maria",
      session: SESSION_ID,
    });
  });

  it("keeps replay access loading, unknown and denied states distinct", () => {
    window.history.replaceState(
      {},
      "",
      `/admin/settings/analytics?tab=people&session=${SESSION_ID}`,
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
      [ADMIN_STATE.analytics.selectedSession]: {
        sessionId: SESSION_ID,
        firstTimestamp: "2026-12-07T10:00:00.000Z",
        lastTimestamp: "2026-12-07T10:05:00.000Z",
        eventCount: 2,
        userId: "maria",
        identifiedMidSession: false,
        hasRecording: true,
      },
    };
    const recordingLink = () =>
      Array.from(container.querySelectorAll("a")).find(
        (anchor) => anchor.textContent?.trim() === "Open recording",
      );

    hoisted.session = { ...hoisted.session, loading: true, session: null };
    renderPanel();
    expect(container.textContent).toContain("Checking replay access…");
    expect(recordingLink()).toBeUndefined();

    hoisted.session = { ...hoisted.session, loading: false, session: null };
    renderPanel();
    expect(container.textContent).toContain("Replay access could not be verified.");
    expect(recordingLink()).toBeUndefined();
    clickByText("Retry");
    expect(hoisted.retryCalls).toBe(1);

    hoisted.session = {
      ...hoisted.session,
      loading: false,
      session: { ...GRANTED, permissions: ["analytics:view"] },
    };
    renderPanel();
    expect(container.textContent).toContain("Recording requires replay access");
    expect(recordingLink()).toBeUndefined();
  });
});
