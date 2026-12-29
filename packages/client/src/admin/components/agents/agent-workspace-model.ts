import {
  type AgentAuthoritySummaryDto,
  type AgentDraftKind,
  type AgentDraftStatus,
  type AgentRunReviewDraftDto,
  type AgentTaskStatusDto,
  agentActorLabel,
  mapAgentTaskStatus,
} from "@noname/contracts";
import type { AgentStartBlockCode } from "../../../components/agents/agent-start-block";
import { fillLabelTemplate } from "../../../lib/label-template";

/** The draft-kind vocabulary as a person reads it (the raw kind stays the secondary API word). */
export type AgentDraftKindLabels = {
  kindLayoutLabel: string;
  kindContentLabel: string;
  kindAggregateTypeLabel: string;
  kindAudienceLabel: string;
  kindTemplateLabel: string;
};

export function draftKindLabel(kind: AgentDraftKind, labels: AgentDraftKindLabels): string {
  switch (kind) {
    case "layout":
      return labels.kindLayoutLabel;
    case "content":
      return labels.kindContentLabel;
    case "aggregate_type":
      return labels.kindAggregateTypeLabel;
    case "audience":
      return labels.kindAudienceLabel;
    case "template":
      return labels.kindTemplateLabel;
  }
}

/** A kind from a server `cannot` row: known kinds get their human label, an unknown one stays as the server word. */
export function draftKindLabelFor(kind: string, labels: AgentDraftKindLabels): string {
  switch (kind) {
    case "layout":
    case "content":
    case "aggregate_type":
    case "audience":
    case "template":
      return draftKindLabel(kind, labels);
    default:
      return kind;
  }
}

export type AgentDraftStatusLabels = {
  draftStatusDraftLabel: string;
  draftStatusApprovedLabel: string;
  draftStatusAppliedLabel: string;
  draftStatusRejectedLabel: string;
};

export function draftStatusLabel(status: AgentDraftStatus, labels: AgentDraftStatusLabels): string {
  switch (status) {
    case "draft":
      return labels.draftStatusDraftLabel;
    case "approved":
      return labels.draftStatusApprovedLabel;
    case "applied":
      return labels.draftStatusAppliedLabel;
    case "rejected":
      return labels.draftStatusRejectedLabel;
  }
}

/** Whether a draft's lifecycle still accepts a review/apply action. */
export function isDraftActionable(draft: Pick<AgentRunReviewDraftDto, "status">): boolean {
  return draft.status === "draft" || draft.status === "approved";
}

/** The drafts the server projects as applyable for this viewer right now. */
export function applyableDrafts(
  drafts: readonly AgentRunReviewDraftDto[],
): AgentRunReviewDraftDto[] {
  return drafts.filter((draft) => isDraftActionable(draft) && draft.canApply);
}

export type ApplyAuthorityLabels = AgentDraftKindLabels & {
  applyAuthorityPrefix: string;
  applyAuthorityAllowedMark: string;
  applyAuthorityDeniedMark: string;
  applyAuthorityNeedsTemplate: string;
  applyAuthorityNotWiredLabel: string;
};

/**
 * RFC §9.3's authority line, built only from the server's per-draft permission projection.
 *
 * The `canApply` flag already includes the review gate, the draft-kind permission and the lifecycle state; the
 * applyPermission key is the route's own human permission. A kind with no actionable draft is omitted so an
 * already-applied run does not read as a permission failure.
 */
export function applyAuthorityLine(
  drafts: readonly AgentRunReviewDraftDto[],
  labels: ApplyAuthorityLabels,
): string | null {
  const actionable = drafts.filter(isDraftActionable);
  if (actionable.length === 0) return null;
  const kinds = [...new Set(actionable.map((draft) => draft.kind))];
  const parts = kinds.map((kind) => {
    const ofKind = actionable.filter((draft) => draft.kind === kind);
    const allowed = ofKind.some((draft) => draft.canApply);
    const mark = allowed ? labels.applyAuthorityAllowedMark : labels.applyAuthorityDeniedMark;
    const denied = ofKind.find((draft) => !draft.canApply);
    const permission = denied?.applyPermission ?? null;
    const suffix = allowed
      ? ""
      : ` ${labels.applyAuthorityNeedsTemplate.replace(
          "{permission}",
          permission ?? labels.applyAuthorityNotWiredLabel,
        )}`;
    return `${draftKindLabel(kind, labels)} ${mark}${suffix}`;
  });
  return `${labels.applyAuthorityPrefix} ${parts.join(" · ")}`;
}

export type AuthorityLineLabels = AgentDraftKindLabels & {
  /** Neutral copy when an actor has no resolved display name or visible email. */
  unknownUserLabel: string;
  authorityRunningAsTemplate: string;
  authorityCanProposeLabel: string;
  authorityReadOnlyLabel: string;
  authorityNoToolsLabel: string;
  authorityCannotPublishLabel: string;
  authorityCanApplyTemplate: string;
  authorityCannotApplyLabel: string;
};

/**
 * The compact authority line shown before starting a run (RFC §9.0/§9.1).
 *
 * Everything here is server-computed: `canPropose`, `allowedTools` presence, `canApply`. The fixed "cannot
 * publish" statement is the RFC's agent invariant (publish is denied for agents), not a permission inferred
 * from a role. Raw tool names never appear as the primary text.
 */
export function authorityLine(
  authority: AgentAuthoritySummaryDto,
  labels: AuthorityLineLabels,
): string {
  const runMode =
    authority.allowedTools.length === 0
      ? labels.authorityNoToolsLabel
      : authority.canPropose
        ? labels.authorityCanProposeLabel
        : labels.authorityReadOnlyLabel;
  const applyKinds = Object.entries(authority.canApply)
    .filter(([, allowed]) => allowed)
    .map(([kind]) => draftKindLabel(kind as AgentDraftKind, labels));
  const applyLine =
    applyKinds.length > 0
      ? labels.authorityCanApplyTemplate.replace("{kinds}", applyKinds.join(", "))
      : labels.authorityCannotApplyLabel;
  return [
    fillLabelTemplate(labels.authorityRunningAsTemplate, {
      actor: agentActorLabel(authority.actor, labels.unknownUserLabel),
    }),
    runMode,
    applyLine,
    labels.authorityCannotPublishLabel,
  ].join(" · ");
}

/** Why the starter cannot use this agent type according to the server's own authority summary. */
export function serverStartReason(authority: AgentAuthoritySummaryDto): string | null {
  return authority.cannot.find((entry) => entry.kind === "start")?.reason ?? null;
}

/**
 * Read the run id from the real `/admin/agents/runs/:runId` URL. This is the deep-link/refresh-safe input; the
 * manifest route has the same `:runId` segment, and an unmatched URL yields an empty id (the panel says so).
 */
export function runIdFromAdminRunPath(pathname: string): string {
  const match = /^\/admin\/agents\/runs\/([^/]+)$/.exec(pathname);
  return match ? decodeURIComponent(match[1] ?? "") : "";
}

/** The composer's "Generate + request review" hand-off is a URL flag; it is idempotent on refresh. */
export function reviewRequestedFromSearch(search: string): boolean {
  return new URLSearchParams(search).get("requestReview") === "1";
}

/** The run workspace URL, including the one-shot review hand-off when requested. */
export function agentRunPath(runId: string, requestReview: boolean): string {
  return `/admin/agents/runs/${encodeURIComponent(runId)}${
    requestReview ? "?requestReview=1" : ""
  }`;
}

export type AgentStartReasonLabels = {
  startBlockedLoadingLabel: string;
  startBlockedNoAgentLabel: string;
  startBlockedNotOwnedLabel: string;
  startBlockedNoProposalLabel: string;
  startBlockedNoAuthorityLabel: string;
  startBlockedServerReasonTemplate: string;
  startBlockedRegistryErrorLabel: string;
  startBlockedRegistryPermissionLabel: string;
  startBlockedAuthorityErrorLabel: string;
};

/** Map the action's start blocker plus the server's own reason to the sentence the layout supplies. */
export function startBlockReason(
  blockCode: AgentStartBlockCode | string | null | undefined,
  serverReason: string | null | undefined,
  labels: AgentStartReasonLabels,
): string | null {
  switch (blockCode) {
    case "loading":
      return labels.startBlockedLoadingLabel;
    case "no_agent":
      return labels.startBlockedNoAgentLabel;
    case "not_owned":
      return labels.startBlockedNotOwnedLabel;
    case "no_proposal":
      return serverReason
        ? labels.startBlockedServerReasonTemplate.replace("{reason}", serverReason)
        : labels.startBlockedNoProposalLabel;
    case "no_authority":
      return serverReason
        ? labels.startBlockedServerReasonTemplate.replace("{reason}", serverReason)
        : labels.startBlockedNoAuthorityLabel;
    case "server_reason":
      return labels.startBlockedServerReasonTemplate.replace("{reason}", serverReason ?? "");
    case "registry_error":
      return labels.startBlockedRegistryErrorLabel;
    case "registry_forbidden":
      return labels.startBlockedRegistryPermissionLabel;
    case "authority_error":
      return labels.startBlockedAuthorityErrorLabel;
    case "none":
    case undefined:
    case null:
      return null;
    default:
      return labels.startBlockedServerReasonTemplate.replace("{reason}", serverReason ?? blockCode);
  }
}
export type AgentRunStatusLabels = {
  statusQueuedLabel: string;
  statusRunningLabel: string;
  statusWaitingLabel: string;
  statusSucceededLabel: string;
  statusFailedLabel: string;
  statusCancelledLabel: string;
};

/** The shared run vocabulary as layout copy (the API's own status stays available as `title`). */
export function runStatusLabel(status: AgentTaskStatusDto, labels: AgentRunStatusLabels): string {
  const runStatus = mapAgentTaskStatus(status);
  switch (runStatus) {
    case "queued":
      return labels.statusQueuedLabel;
    case "running":
      return labels.statusRunningLabel;
    case "waiting":
      return labels.statusWaitingLabel;
    case "succeeded":
      return labels.statusSucceededLabel;
    case "failed":
      return labels.statusFailedLabel;
    case "cancelled":
      return labels.statusCancelledLabel;
  }
}
