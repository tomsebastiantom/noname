import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  agentApprovalItems,
  agentApprovalRequests,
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

  it("declares the approval request/item, kill-switch and registry keysets", () => {
    expect(names(agentApprovalRequests)).toEqual(
      expect.arrayContaining([
        "agent_approval_requests_org_task_created_idx",
        "agent_approval_requests_org_status_idx",
      ]),
    );
    expect(names(agentApprovalItems)).toEqual(
      expect.arrayContaining([
        "agent_approval_items_request_tool_call_unique",
        "agent_approval_items_org_task_request_idx",
      ]),
    );
    expect(names(agentKillSwitches)).toContain("agent_kill_switches_org_scope_created_id_idx");
    expect(names(registeredAgents)).toEqual(
      expect.arrayContaining([
        "registered_agents_org_slug_id_idx",
        "registered_agents_org_owner_idx",
      ]),
    );
  });
});
