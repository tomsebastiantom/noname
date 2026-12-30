import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * L146 / UX-GEN-07 source census.
 *
 * These are the list surfaces that adopted the shared AdminListState. A list that drops back to
 * hand-rolled loading/empty rows, or reintroduces a raw table for its records, fails this guard.
 * Orders is deliberately absent until L156 merges.
 */
const MIGRATED_LISTS = [
  ["Routes list", "packages/client/src/admin/components/pages/PageEntryAdmin.tsx"],
  ["Layouts list", "packages/client/src/admin/components/layout/LayoutEntryAdmin.tsx"],
  ["Content entries", "packages/client/src/admin/components/content/content-entry-list.tsx"],
  ["Workflows list", "packages/client/src/admin/components/workflows/WorkflowsAdmin.tsx"],
  ["Workflow runs", "packages/client/src/admin/components/workflows/RunHistory.tsx"],
  ["Agents tasks", "packages/client/src/admin/components/agents/AgentsAdminForm.tsx"],
  ["Agents registry", "packages/client/src/admin/components/agents/registry-card.tsx"],
  ["Analytics lists", "packages/client/src/admin/components/analytics/AnalyticsEventsAdmin.tsx"],
  ["Errors list", "packages/client/src/admin/components/errors/ErrorsAdmin.tsx"],
  ["Requests list", "packages/client/src/admin/components/requests/RequestsAdmin.tsx"],
  ["Forms list", "packages/client/src/admin/components/forms/FormsAdmin.tsx"],
  ["Team roster", "packages/client/src/admin/components/team/UsersAdminForm.tsx"],
  ["Feature flags", "packages/client/src/admin/components/flags/FeatureFlagsAdmin.tsx"],
  ["Schedules list", "packages/client/src/admin/components/schedules/SchedulesAdmin.tsx"],
  [
    "Integration contacts",
    "packages/client/src/admin/components/integrations/CommsContactsAdmin.tsx",
  ],
  [
    "Integration deliveries",
    "packages/client/src/admin/components/integrations/CommsDeliveriesAdmin.tsx",
  ],
  [
    "Integration webhooks",
    "packages/client/src/admin/components/integrations/WebhookSubscriptionsAdmin.tsx",
  ],
  ["Sessions list", "packages/client/src/admin/components/sessions/SessionsAdmin.tsx"],
] as const;

/**
 * Surfaces whose state machine is shared but whose record grid stays bespoke: Platform tenants renders
 * inline domain/locales forms as extra rows, and Forms submissions keeps a select-all/expand grid.
 */
const STATE_ONLY_LISTS = [
  ["Platform tenants", "packages/client/src/admin/components/platform/PlatformTenantsAdmin.tsx"],
] as const;

/** Run history and Forms keep raw tables for detail/submission interactions outside their list shell. */
const RAW_TABLE_EXCEPTIONS = new Map([
  [
    "packages/client/src/admin/components/workflows/RunHistory.tsx",
    ["      {missing ? (", "      {detailLoading ? ("],
  ],
  [
    "packages/client/src/admin/components/forms/FormsAdmin.tsx",
    ["function Listview(", "function EditorView("],
  ],
]);

function sourceOf(file: string): string {
  return readFileSync(path.join(process.cwd(), file), "utf8");
}

function listRegion(file: string): string {
  const source = sourceOf(file);
  const bounds = RAW_TABLE_EXCEPTIONS.get(file);
  if (!bounds) return source;
  const start = source.indexOf(bounds[0]!);
  const end = source.indexOf(bounds[1]!, start + 1);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe("admin list state census", () => {
  for (const [name, file] of MIGRATED_LISTS) {
    it(`${name} renders its records through AdminListState`, () => {
      const region = listRegion(file);
      expect(region).toContain("AdminListState");
      expect(region).not.toContain("<table");
    });
  }

  for (const [name, file] of STATE_ONLY_LISTS) {
    it(`${name} routes its state through AdminListState`, () => {
      expect(sourceOf(file)).toContain("AdminListState");
    });
  }

  it("Forms submissions routes its state through AdminListState", () => {
    const source = sourceOf("packages/client/src/admin/components/forms/FormsAdmin.tsx");
    const start = source.indexOf("function SubmissionsView(");
    const end = source.indexOf("function PasswordGateControl(", start + 1);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(source.slice(start, end)).toContain("AdminListState");
  });

  it("is a real list of migrated surfaces, including the shared component", () => {
    expect(MIGRATED_LISTS.length).toBeGreaterThanOrEqual(17);
    expect(STATE_ONLY_LISTS.length).toBeGreaterThanOrEqual(1);
    expect(sourceOf("packages/client/src/admin/components/shared/AdminListState.tsx")).toContain(
      "adminListPhase",
    );
    expect(RAW_TABLE_EXCEPTIONS.size).toBe(2);
  });
});
