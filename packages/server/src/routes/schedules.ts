import type { AgentTaskDTO } from "../domains/agent/ports";
import { enqueueAgentTask } from "../domains/agent/queue";
import { createReplayRetentionStore } from "../domains/analytics/replay-retention-store";
import {
  createReplayRetentionSweep,
  type ReplayRetentionSweepAnalytics,
} from "../domains/analytics/replay-retention-sweep";
import type { ReplayBlobStorage } from "../domains/analytics/replay-storage";
import { sweepAudienceReceipts } from "../domains/audiences/receipt-retention";
import { createPostgresLifecycleAttemptStore } from "../domains/auth/adapters/lifecycle-attempts";
import { createLifecycleAttemptRetentionHandler } from "../domains/auth/lifecycle-attempt-retention";
import type { verifyAuditChains as VerifyAuditChains } from "../domains/evidence/chain-verify";
import type { EvidenceService } from "../domains/evidence/ports";
import type { NotificationsService, NotificationsStore } from "../domains/notifications/ports";
import { createSchedulesDomain } from "../domains/schedules";
import { createScheduleStore } from "../domains/schedules/adapters/postgres-store";
import type { ScheduleHandler } from "../domains/schedules/definitions";
import type { TenantDirectoryService } from "../domains/tenant-registry/ports";
import { recordRuntimeLeaseReclaims } from "../kernel/runtime/metrics";
import type { ErrorObservationSink } from "../kernel/errors/error-observation";
import { checkRetentionThresholds } from "../platform/retention-thresholds";

/** The two workflow services the schedule handlers drive (resume parked runs, purge expired history). */
type ScheduleWorkflows = {
  store: {
    listDueRuns(now: Date, limit: number): Promise<unknown[]>;
    /** Parents parked on a child (no deadline): only the stranded ones are work for this schedule. */
    listParkedParentsOfTerminalChildren(limit: number): Promise<unknown[]>;
  };
  service: {
    resumeDue(): Promise<{ resumed: number; failed: number }>;
    purgeHistory(days: number, limit: number): Promise<{ runs: number }>;
  };
};

/** The audience storage slice the decision-cleanup handler needs. */
type ScheduleAudiences = {
  storage: { cleanupExpiredExperienceDecisions(at: Date): Promise<unknown> };
};

/** The submissions slice the retention handler purges. */
type ScheduleSubmissions = { purgeExpired(batch: number): Promise<number> };

export type ScheduleDeps = {
  db: Parameters<typeof createScheduleStore>[0];
  evidence: EvidenceService;
  retentionHandler: ScheduleHandler;
  /** The analytics reads + blob store the replay-retention apply uses — the sweep gets the same ones, not copies. */
  replayRetention: {
    analytics: ReplayRetentionSweepAnalytics;
    storage: ReplayBlobStorage | null;
  };
  audiences: ScheduleAudiences;
  formSubmissions: ScheduleSubmissions;
  notificationsStore: NotificationsStore;
  notifications: { service: NotificationsService };
  workflows: ScheduleWorkflows;
  tenantDirectory: { service: TenantDirectoryService };
  verifyAuditChains: typeof VerifyAuditChains;
  digestVariables(items: Array<{ variables?: Record<string, string> }>): Record<string, string>;
  workflowSweepLimit: number;
  /** Abandoned agent runs come back as claimable work (SRV-EX-01). */
  agentTasks: { reclaimStale(olderThan: Date, limit?: number): Promise<AgentTaskDTO[]> };
  /** How old a heartbeat must be before its run counts as abandoned. */
  agentStaleAfterMs: number;
  workerErrorSink?: ErrorObservationSink | null;
};

/**
 * Composes the schedule domain: the periodic jobs, each bounded per run and dry-run by default. The mount lives with the other platform surfaces.
 * Extracted from `bootstrap.ts` (SRV-C-01) — the handler map is the domain's own vocabulary and does not belong in composition.
 */
export function createSchedules(deps: ScheduleDeps): ReturnType<typeof createSchedulesDomain> {
  // The scheduled replay-retention sweep is the console's "Apply retention now", per tenant and on a timer. Building it
  // here (not in `bootstrap.ts`) keeps composition there to one dep line, and the factory keeps the per-tenant loop,
  // the orphan probe and the dry-run counts testable without the whole service graph.
  const replayRetentionSweep = createReplayRetentionSweep({
    analytics: deps.replayRetention.analytics,
    storage: deps.replayRetention.storage,
    retention: createReplayRetentionStore(deps.replayRetention.storage),
  });

  const authLifecycleAttemptsRetention = createLifecycleAttemptRetentionHandler({
    store: createPostgresLifecycleAttemptStore(deps.db),
  });

  const schedules = createSchedulesDomain({
    store: createScheduleStore(deps.db),
    evidence: deps.evidence,
    workerErrorSink: deps.workerErrorSink ?? null,
    handlers: {
      "tenant-retention-purge": deps.retentionHandler,
      // Retention is the control for these receipts (SRV-CX-09), so this one deletes for real unless an operator pauses it.
      "audience-receipts-retention": async ({ dryRun }) => {
        if (dryRun) return { items: 0, dryRun };
        const { deleted } = await sweepAudienceReceipts(deps.db as never);
        return { items: deleted, dryRun };
      },
      // A run whose worker died stops being a run and becomes claimable work again, bounded per tick (SRV-EX-01).
      "agent-reclaim-stale": async ({ dryRun }) => {
        if (dryRun) return { items: 0, dryRun };
        const reclaimed = await deps.agentTasks.reclaimStale(
          new Date(Date.now() - deps.agentStaleAfterMs),
          50,
        );
        recordRuntimeLeaseReclaims("agent_task", reclaimed.length);
        // Reclaimed work is claimable again but not queued by the flip itself: enqueue it, or it sits `pending` forever.
        for (const task of reclaimed) {
          await enqueueAgentTask({
            id: task.id,
            orgId: task.orgId,
            type: task.type,
            prompt: task.prompt,
            input: task.input,
          });
        }
        return { items: reclaimed.length, dryRun };
      },
      // Read-only: warns when a table crosses the size that reopens the retention decision (SRV-DO-09). Dry-run is irrelevant here and is reported through.
      "retention-threshold-watch": async ({ dryRun }) => {
        const { breaches } = await checkRetentionThresholds(deps.db as never);
        return { items: breaches.length, dryRun };
      },
      // Bounded per run, and the only place expired decisions are pruned (SRV-DO-01).
      "audiences-decision-cleanup": async ({ dryRun }) => {
        if (dryRun) return { items: 0, dryRun };
        await deps.audiences.storage.cleanupExpiredExperienceDecisions(new Date());
        return { items: 0, dryRun };
      },
      // Bounded per run: a large backlog is drained across ticks rather than holding one long transaction.
      "forms-retention-purge": async ({ dryRun }) => ({
        items: dryRun ? 0 : await deps.formSubmissions.purgeExpired(500),
        dryRun,
      }),
      // RFC-COMMS-003: replay due scheduled sends. At-least-once — a crash between notify and the
      // processed mark re-sends rather than drops, which is the right direction for reminders.
      "comms-scheduled-scan": async ({ dryRun }) => {
        const due = await deps.notificationsStore.listDueScheduled(new Date(), 50);
        let sent = 0;
        if (!dryRun) {
          for (const row of due) {
            await deps.notifications.service.notify(row.orgId, row.payload);
            await deps.notificationsStore.markScheduledProcessed(row.id);
            sent += 1;
          }
        }
        return { items: dryRun ? due.length : sent, dryRun };
      },
      // RFC-COMMS-003b: one message per (tenant, person, digest key) whose window closed.
      "comms-digest-flush": async ({ dryRun }) => {
        const groups = await deps.notificationsStore.listDueDigestGroups(new Date(), 50);
        let sent = 0;
        if (!dryRun) {
          for (const group of groups) {
            const first = group.items[0];
            if (!first) continue;
            await deps.notifications.service.notify(group.orgId, {
              trigger: first.trigger,
              to: first.to,
              phone: first.phone,
              userId: group.userId,
              variables: { ...(first.variables ?? {}), ...deps.digestVariables(group.items) },
              idempotencyKey: `digest:${group.digestKey}:${group.itemIds[0]}`,
            });
            await deps.notificationsStore.markDigestFlushed(group.itemIds);
            sent += 1;
          }
        }
        return { items: dryRun ? groups.length : sent, dryRun };
      },
      // RFC-WORKFLOW-002 §5: advance parked runs whose deadline passed. Bounded per tick, oldest
      // deadline first, and dry-run by default like every schedule.
      "workflows-resume": async ({ dryRun }) => {
        const due = await deps.workflows.store.listDueRuns(new Date(), deps.workflowSweepLimit);
        // A parent parked on a child has no deadline, so `listDueRuns` cannot see it. The stranded ones (child terminal or
        // gone) are settled by the recovery pass inside `resumeDue`; counting them here keeps the pre-enable "is anything
        // stuck?" preview honest — otherwise those runs are invisible until a human looks at the run list.
        const stranded = await deps.workflows.store.listParkedParentsOfTerminalChildren(
          deps.workflowSweepLimit,
        );
        if (dryRun) return { items: due.length + stranded.length, dryRun };
        const result = await deps.workflows.service.resumeDue();
        return { items: result.resumed + result.failed, dryRun };
      },
      // SRV-DO-03: the tamper-evident audit chain had a verifier nothing ran. This walks each tenant's chain
      // from sequence 1 and logs the first break. Read-only, so dry-run still verifies.
      "evidence-chain-verify": async ({ dryRun }) => {
        const tenants = await deps.tenantDirectory.service.list({ limit: 500 });
        const summary = await deps.verifyAuditChains({
          listOrgIds: async () => tenants.map((tenant) => tenant.orgId),
          listChainPage: (orgId, afterSequence, limit) =>
            deps.evidence.listAuditChainPage(orgId, afterSequence, limit),
          onMismatch: ({ orgId, brokenAtSequence, reason }) => {
            console.error(
              `[schedules] audit chain broken for ${orgId} at sequence ${brokenAtSequence} (${reason})`,
            );
          },
        });
        return { items: dryRun ? summary.orgsChecked : summary.eventsChecked, dryRun };
      },
      // Terminal runs older than the retention window are deleted with their timeline. Bounded per
      // run; dry-run by default, so a deployment cannot delete audit history until enabled.
      "workflows-retention": async ({ dryRun }) => {
        if (dryRun) return { items: 0, dryRun };
        const days = Number(process.env.WORKFLOW_RUN_RETENTION_DAYS ?? "90");
        const purged = await deps.workflows.service.purgeHistory(days, 500);
        return { items: purged.runs, dryRun };
      },
      // Terminal lifecycle attempts are bounded history; the evidence chain is the audit record. Bounded per run,
      // open attempts never selectable, dry-run counts without deleting.
      "auth-lifecycle-attempts-retention": authLifecycleAttemptsRetention,
      // The replay retention apply the console calls, on a timer and for every tenant with recorded replay. The
      // handler owns the per-tenant loop, the orphan probe and the dry-run counts; this map only names it.
      "replay-retention-sweep": replayRetentionSweep,
    },
  });
  return schedules;
}
