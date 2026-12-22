import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  agentApprovals,
  agentDrafts,
  agentKillSwitches,
  agentTasks,
  registeredAgents,
} from "./schema";

const names = (table: Parameters<typeof getTableConfig>[0]) =>
  getTableConfig(table).indexes.map((entry) => entry.config.name);

describe("agent keyset indexes", () => {
  it("declares the converted task and draft list keysets", () => {
    expect(names(agentTasks)).toEqual(
      expect.arrayContaining([
        "agent_tasks_org_created_id_idx",
        "agent_tasks_org_status_created_id_idx",
        "agent_tasks_org_type_created_id_idx",
        "agent_tasks_org_registered_created_id_idx",
      ]),
    );
    expect(names(agentDrafts)).toEqual(
      expect.arrayContaining([
        "agent_drafts_org_created_id_idx",
        "agent_drafts_org_status_created_id_idx",
        "agent_drafts_org_task_created_id_idx",
      ]),
    );
  });

  it("declares the approval, kill-switch and registry keysets", () => {
    expect(names(agentApprovals)).toContain("agent_approvals_org_task_created_id_idx");
    expect(names(agentKillSwitches)).toContain("agent_kill_switches_org_scope_created_id_idx");
    expect(names(registeredAgents)).toEqual(
      expect.arrayContaining([
        "registered_agents_org_slug_id_idx",
        "registered_agents_org_owner_idx",
      ]),
    );
  });
});
