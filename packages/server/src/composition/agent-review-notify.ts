import { AGENT_REVIEW_REQUESTED_TRIGGER, agentActorLabel } from "@noname/contracts";
import {
  AGENT_REVIEW_UNKNOWN_REQUESTER,
  type AgentReviewRequestedHook,
  agentReviewNotifyVariables,
} from "../domains/agent/review-notify";
import { roleCanReviewAgents } from "../domains/agent/task-review-guard";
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
  findRegisteredAgent: (
    orgId: string,
    registeredAgentId: string,
  ) => Promise<{ ownerUserId: string | null } | null>;
}

const REVIEW_CHANNELS = ["email", "in_app"] as const;

function isEligibleReviewer(user: TeamUser, ownerUserId: string | null): boolean {
  if (user.state !== USER_STATE_ACTIVE) return false;
  if (ownerUserId !== null && user.userId === ownerUserId) return true;
  return roleCanReviewAgents(user.role);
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
    if (event.registeredAgentId) {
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
    const requesterLabel = agentActorLabel(
      {
        userId: event.requestedBy,
        displayName: requester?.displayName ?? null,
        email: requester?.email ?? null,
      },
      AGENT_REVIEW_UNKNOWN_REQUESTER,
    );

    for (const recipient of recipients) {
      const variables = agentReviewNotifyVariables({
        event,
        recipientName: recipient.displayName.trim() || recipient.email,
        requester: requesterLabel,
      });
      // In-app only needs the person; email needs an address. A reviewer with no email still
      // receives the in-app item, and the email channel is simply not offered for them.
      const channels = recipient.email.trim() ? REVIEW_CHANNELS : (["in_app"] as const);
      for (const channel of channels) {
        try {
          await deps.notify(event.orgId, {
            trigger: AGENT_REVIEW_REQUESTED_TRIGGER,
            to: recipient.email,
            userId: recipient.userId,
            variables,
            channel,
            // Stable per request/recipient/channel. The route invokes this hook only when it
            // opens a new request, so a re-request edits the open row without re-notifying.
            idempotencyKey: `agent-review-requested:${event.requestId}:${recipient.userId}:${channel}`,
          });
        } catch (cause) {
          noteSwallowed("agent.review-notify", cause);
        }
      }
    }
  };
}
