import type { AgentAuthoritySummaryDto, AgentRunReviewDraftDto } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import {
  applyAuthorityLine,
  applyableDrafts,
  authorityLine,
  draftKindLabelFor,
  reviewRequestedFromSearch,
  runIdFromAdminRunPath,
  runStatusLabel,
  startBlockReason,
} from "./agent-workspace-model";

const KIND_LABELS = {
  kindLayoutLabel: "Layout",
  kindContentLabel: "Content",
  kindAggregateTypeLabel: "Automation",
  kindAudienceLabel: "Audience",
  kindTemplateLabel: "Notification template",
};

const AUTHORITY_LABELS = {
  ...KIND_LABELS,
  unknownUserLabel: "Unknown user",
  authorityRunningAsTemplate: "Running as: {actor}",
  authorityCanProposeLabel: "can read + propose drafts",
  authorityReadOnlyLabel: "can read only",
  authorityNoToolsLabel: "no tools are within your permissions",
  authorityCannotPublishLabel: "cannot publish",
  authorityCanApplyTemplate: "can apply {kinds}",
  authorityCannotApplyLabel: "cannot apply drafts",
  applyAuthorityPrefix: "You can apply:",
  applyAuthorityAllowedMark: "✓",
  applyAuthorityDeniedMark: "✗",
  applyAuthorityNeedsTemplate: "(needs {permission})",
  applyAuthorityNotWiredLabel: "not wired",
};

const START_LABELS = {
  startBlockedLoadingLabel: "loading",
  startBlockedNoAgentLabel: "no agent",
  startBlockedNotOwnedLabel: "not owned",
  startBlockedNoProposalLabel: "no proposal",
  startBlockedNoAuthorityLabel: "no authority",
  startBlockedServerReasonTemplate: "Start is unavailable: {reason}",
  startBlockedRegistryErrorLabel: "registry error",
  startBlockedRegistryPermissionLabel: "registry permission",
  startBlockedAuthorityErrorLabel: "authority error",
};

const AUTHORITY: AgentAuthoritySummaryDto = {
  agentType: "site_builder",
  actor: { userId: "user-1", displayName: "Ada Admin", email: "ada@example.test" },
  allowedTools: ["readContentInventory", "generateLayoutDraft", "generateContentDraft"],
  canPropose: true,
  canApply: { layout: true, content: true },
  cannot: [],
};

function draft(overrides: Partial<AgentRunReviewDraftDto> = {}): AgentRunReviewDraftDto {
  return {
    id: "draft-1",
    kind: "layout",
    operation: "create",
    status: "draft",
    validated: true,
    summary: "New landing page",
    appliedRef: null,
    title: "Home",
    locale: "en-US",
    target: "home",
    applyPermission: "layout:draft_write",
    canApprove: true,
    canApply: true,
    createdAt: "2026-12-21T10:00:00.000Z",
    appliedBy: null,
    diff: null,
    ...overrides,
  };
}

describe("agent authority line", () => {
  it("renders the server's propose/apply facts without naming raw tools", () => {
    const line = authorityLine(AUTHORITY, AUTHORITY_LABELS);
    expect(line).toBe(
      "Running as: Ada Admin · can read + propose drafts · can apply Layout, Content · cannot publish",
    );
    expect(line).not.toContain("user-1");
    expect(line).not.toContain("generateLayoutDraft");
  });

  it("uses neutral copy, never the raw id, when no name or visible email resolves", () => {
    const line = authorityLine(
      {
        ...AUTHORITY,
        actor: { userId: "user-1", displayName: "  ", email: "ada@example.test" },
      },
      AUTHORITY_LABELS,
    );
    expect(line).toContain("Running as: ada@example.test ·");

    const unresolved = authorityLine(
      { ...AUTHORITY, actor: { userId: "user-1", displayName: null, email: null } },
      AUTHORITY_LABELS,
    );
    expect(unresolved).toContain("Running as: Unknown user ·");
    expect(unresolved).not.toContain("user-1");
  });

  it("says read-only when the ceiling holds reads but no proposal", () => {
    expect(
      authorityLine(
        {
          ...AUTHORITY,
          allowedTools: ["readDocument"],
          canPropose: false,
          canApply: { layout: false, content: false },
        },
        AUTHORITY_LABELS,
      ),
    ).toContain("can read only");
  });
});

describe("draft apply authority line", () => {
  it("marks each actionable kind from the server's projected canApply and permission", () => {
    const line = applyAuthorityLine(
      [
        draft(),
        draft({
          id: "draft-2",
          kind: "content",
          applyPermission: "content:draft_write",
          canApply: false,
        }),
      ],
      AUTHORITY_LABELS,
    );
    expect(line).toBe("You can apply: Layout ✓ · Content ✗ (needs content:draft_write)");
  });

  it("omits terminal drafts instead of reporting their permission as missing", () => {
    const line = applyAuthorityLine(
      [draft({ status: "applied", canApprove: false, canApply: false })],
      AUTHORITY_LABELS,
    );
    expect(line).toBeNull();
  });
});

describe("start blockers", () => {
  it("uses the server's own reason verbatim when one exists", () => {
    expect(
      startBlockReason(
        "no_proposal",
        "none of this agent's tools are within your permissions",
        START_LABELS,
      ),
    ).toBe("Start is unavailable: none of this agent's tools are within your permissions");
  });

  it("explains no registered agent and ownership separately", () => {
    expect(startBlockReason("no_agent", null, START_LABELS)).toBe("no agent");
    expect(startBlockReason("not_owned", null, START_LABELS)).toBe("not owned");
    expect(startBlockReason("registry_forbidden", null, START_LABELS)).toBe("registry permission");
    expect(startBlockReason("none", null, START_LABELS)).toBeNull();
  });
});

describe("draft projection helpers", () => {
  it("keeps only drafts the viewer may apply right now", () => {
    const drafts = [
      draft(),
      draft({ id: "d2", canApply: false, applyPermission: "content:draft_write" }),
      draft({ id: "d3", status: "applied", canApprove: false, canApply: false }),
    ];
    expect(applyableDrafts(drafts).map((item) => item.id)).toEqual(["draft-1"]);
  });

  it("labels known draft kinds and leaves an unknown server kind as-is", () => {
    expect(draftKindLabelFor("layout", KIND_LABELS)).toBe("Layout");
    expect(draftKindLabelFor("redirect_map", KIND_LABELS)).toBe("redirect_map");
  });

  it("maps every run status to layout copy", () => {
    const labels = {
      statusQueuedLabel: "Queued",
      statusRunningLabel: "Running",
      statusWaitingLabel: "Waiting for approval",
      statusSucceededLabel: "Succeeded",
      statusFailedLabel: "Failed",
      statusCancelledLabel: "Cancelled",
    };
    expect(runStatusLabel("awaiting_approval", labels)).toBe("Waiting for approval");
    expect(runStatusLabel("completed", labels)).toBe("Succeeded");
    expect(runStatusLabel("rejected", labels)).toBe("Cancelled");
  });
});

describe("deep-link URL inputs", () => {
  it("reads the run id from the refresh-safe workspace path", () => {
    expect(runIdFromAdminRunPath("/admin/agents/runs/run-1")).toBe("run-1");
    expect(runIdFromAdminRunPath("/admin/agents/runs/a%20b")).toBe("a b");
    expect(runIdFromAdminRunPath("/admin/agents/create")).toBe("");
    expect(runIdFromAdminRunPath("/admin/agents/runs/")).toBe("");
  });

  it("reads the composer's review hand-off flag without treating other values as true", () => {
    expect(reviewRequestedFromSearch("?requestReview=1")).toBe(true);
    expect(reviewRequestedFromSearch("?requestReview=0")).toBe(false);
    expect(reviewRequestedFromSearch("")).toBe(false);
  });
});
