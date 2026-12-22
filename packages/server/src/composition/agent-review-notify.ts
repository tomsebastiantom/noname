import { hasPermission, PERMISSIONS, ROLE_PERMISSIONS } from "@noname/auth";
import { AGENT_REVIEW_REQUESTED_TRIGGER } from "@noname/contracts";
import {
  type AgentReviewRequestedHook,
  agentReviewNotifyVariables,
} from "../domains/agent/review-notify";
import type { TeamUser } from "../domains/auth/ports";
import { USER_STATE_ACTIVE } from "../domains/auth/scope/last-admin";
import type { NotifyInput } from "../domains/notifications/ports";
import { noteSwallowed } from "../platform/swallowed";

/**
 * Composition for AR-AA-NOTIFY: notify eligible reviewers once a request-review has committed.
 *
 * Eligibility is the same rule the review route enforces (`AGENT_MANAGE` or the registered agent's
 * owner), read from the staff roster and the registry rather than from the run's authority snapshot.
 * The hook is best-effort: the request row and audit event are already durable, so a failed roster
 * read, agent read or send is recorded with `noteSwallowed` and never fails the HTTP call.
 */
export interface AgentReviewNotifyDeps {
  notify: (orgId: string, input: NotifyInput) => Promise<unknown>;
  listTeamUsers: (orgId: string) => Promise<TeamUser[]>;
  findRegisteredAgent?: (
    orgId: string,
    registeredAgentId: string,
  ) => Promise<{ ownerUserId: string | null } | null>;
}

const REVIEW_CHANNELS = ["email", "in_app"] as const;

function isActiveEmailHolder(user: TeamUser): boolean {
  return user.state === USER_STATE_ACTIVE && user.email.trim().length > 0;
}

function isEligibleReviewer(user: TeamUser, ownerUserId: string | null): boolean {
  if (!isActiveEmailHolder(user)) return false;
  if (ownerUserId !== null && user.userId === ownerUserId) return true;
  const rolePermissions = ROLE_PERMISSIONS[user.role] ?? [];
  return hasPermission(rolePermissions, PERMISSIONS.AGENT_MANAGE);
}

/**
 * The staff roster filtered to active reviewers: agent admins plus the run's registered-agent
 * owner, minus the requester, one entry per person.
 */
export function selectAgentReviewRecipients(
  roster: readonly TeamUser[],
  ownerUserId: string | null,
  requestedBy: string,
): TeamUser[] {
  const seen = new Set<string>();
  const recipients: TeamUser[] = [];
  for (const user of roster) {
    if (user.userId === requestedBy) continue;
    if (!isEligibleReviewer(user, ownerUserId)) continue;
    if (seen.has(user.userId)) continue;
    seen.add(user.userId);
    recipients.push(user);
  }
  return recipients;
}

export function createAgentReviewRequestedHook(
  deps: AgentReviewNotifyDeps,
): AgentReviewRequestedHook {
  return async (event) => {
    let roster: TeamUser[];
    try {
      roster = await deps.listTeamUsers(event.orgId);
    } catch (cause) {
      noteSwallowed("agent.review-notify", cause);
      return;
    }

    let ownerUserId: string | null = null;
    if (event.registeredAgentId && deps.findRegisteredAgent) {
      try {
        ownerUserId =
          (await deps.findRegisteredAgent(event.orgId, event.registeredAgentId))?.ownerUserId ??
          null;
      } catch (cause) {
        // The admin roster is still a valid audience when the agent lookup fails.
        noteSwallowed("agent.review-notify", cause);
      }
    }

    const recipients = selectAgentReviewRecipients(roster, ownerUserId, event.requestedBy);
    if (recipients.length === 0) return;
    const requester = roster.find((user) => user.userId === event.requestedBy);
    const requesterLabel =
      requester?.displayName.trim() || requester?.email.trim() || event.requestedBy;

    for (const recipient of recipients) {
      const variables = agentReviewNotifyVariables({
        event,
        recipientName: recipient.displayName.trim() || recipient.email,
        requester: requesterLabel,
      });
      for (const channel of REVIEW_CHANNELS) {
        try {
          await deps.notify(event.orgId, {
            trigger: AGENT_REVIEW_REQUESTED_TRIGGER,
            to: recipient.email,
            userId: recipient.userId,
            variables,
            channel,
            // One notification per request, recipient and channel; the route's request upsert
            // keeps the same request id while this review stays open.
            idempotencyKey: `agent-review-requested:${event.requestId}:${recipient.userId}:${channel}`,
          });
        } catch (cause) {
          noteSwallowed("agent.review-notify", cause);
        }
      }
    }
  };
}
