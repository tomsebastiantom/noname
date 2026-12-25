// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchAgentKillSwitches, fetchRegisteredAgents } from "./agents";

/**
 * The client consumers of the three former array endpoints now parse the shared cursor page
 * envelope, send standard limit/cursor fields, and refuse the removed array shapes.
 */
const fetchMock = vi.fn();

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const AGENT = {
  id: "00000000-0000-4000-8000-000000000001",
  orgId: "org-1",
  slug: "editor",
  label: "Editor",
  ownerUserId: "user-1",
  zitadelAgentUserId: null,
  allowedTools: [],
  createdAt: "2026-12-05T00:00:00.000Z",
};
const SWITCH = {
  orgId: "org-1",
  scope: "tenant",
  agentId: null,
  enabled: true,
  reason: "incident",
  updatedBy: { userId: "user-1", displayName: "Ada Admin", email: "ada@example.test" },
  updatedAt: "2026-12-05T00:00:00.000Z",
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("agent collection page consumers", () => {
  it("parses the registry page and sends limit, cursor and mine", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ data: { items: [AGENT], nextCursor: "next-registry" } }),
    );

    const page = await fetchRegisteredAgents(10, "cursor-1", { mine: true });

    expect(page).toEqual({ items: [AGENT], nextCursor: "next-registry" });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/agents/registry?mine=true&limit=10&cursor=cursor-1",
    );
  });

  it("parses the kill-switch page", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ data: { items: [SWITCH], nextCursor: "next-switch" } }),
    );

    const page = await fetchAgentKillSwitches(100, "cursor-2");

    expect(page).toEqual({ items: [SWITCH], nextCursor: "next-switch" });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/agents/kill-switches?limit=100&cursor=cursor-2",
    );
  });

  it("refuses the removed array-shaped registry and kill-switch responses", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [AGENT] }));
    await expect(fetchRegisteredAgents()).rejects.toThrow(/did not match its contract/);

    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { switches: [SWITCH] } }));
    await expect(fetchAgentKillSwitches()).rejects.toThrow(/did not match its contract/);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ data: { items: [AGENT], nextCursor: null, total: 1 } }),
    );
    await expect(fetchRegisteredAgents()).rejects.toThrow(/did not match its contract/);
  });
});
