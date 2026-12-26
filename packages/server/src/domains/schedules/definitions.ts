/**
 * Every scheduled job the platform runs — **defined here, in code**.
 *
 * Why code and not rows: a schedule is behaviour, and behaviour belongs in review. A definition added in a PR is
 * visible, diffable, and impossible to drift from its handler; a row created at runtime is neither.
 *
 * The runtime knobs an operator legitimately needs — pause, and "run it at 04:00 instead" — live in
 * `schedule_state`, and an override is cleared by deleting it, which restores the default below.
 */
export type ScheduleDefinition = {
  /** Stable id: used as the BullMQ jobId and as the audit subject. Never change it casually. */
  name: string;
  description: string;
  /** Cron expression (5 fields). The state table may override it at runtime. */
  defaultPattern: string;
  /**
   * Defaults this definition shipped with before. Only an auto-created schedule (`isDefault`) still on one of
   * these is moved to the current default at boot; operator-chosen patterns and custom schedules are untouched.
   */
  retiredDefaultPatterns?: readonly string[];
  /**
   * Handlers start in dry-run unless explicitly told otherwise. A new schedule must not be able to destroy data
   * merely by being deployed.
   */
  dryRunDefault: boolean;
};

export const SCHEDULE_DEFINITIONS: ScheduleDefinition[] = [
  {
    // Deliberately NOT dry-run by default (SRV-CX-09): the owner decided that activity receipts retain subject and facts, which makes the retention window the
    // control. A dry-run default would reproduce exactly the bug the decision fixed — receipts kept forever because nothing ran.
    name: "audience-receipts-retention",
    description:
      "Delete processed activity receipts older than AUDIENCE_RECEIPT_RETENTION_DAYS (default 90). Retention is the control for the personal data these receipts hold (SRV-CX-09), so this deletion must actually run — bounded per call.",
    defaultPattern: "45 3 * * *",
    dryRunDefault: false,
  },
  {
    // Not dry-run: an abandoned run is work nobody is doing, and reclaiming it is the fix, not a rehearsal (SRV-EX-01).
    name: "agent-reclaim-stale",
    description:
      "Return agent runs whose worker stopped heartbeating to the pending queue, so a dead claim does not strand a task for ever. Bounded per tick.",
    defaultPattern: "*/15 * * * *",
    dryRunDefault: false,
  },
  {
    name: "retention-threshold-watch",
    description:
      "Warn when a table crosses the size that reopens the retention decision (SRV-DO-09, FINDINGS-STATUS §19): schedule_runs or comms_deliveries above 1,000,000 rows or 5 GB. Read-only — it samples sizes and logs, so dry-run changes nothing.",
    defaultPattern: "30 6 * * *",
    dryRunDefault: true,
  },
  {
    name: "audiences-decision-cleanup",
    description:
      "Delete expired experience decisions. Moved out of the resolve path (SRV-DO-01): a read that prunes is a GET with a write side effect, and its cost grew with the table.",
    defaultPattern: "15 4 * * *",
    dryRunDefault: true,
  },
  {
    name: "tenant-retention-purge",
    description:
      "Purge tenants that were soft-deleted longer than RETENTION_DAYS: removes inventory and provisioning rows and deletes the IdP org, keeping one platform audit row per tenant.",
    defaultPattern: "0 3 * * *",
    dryRunDefault: true,
  },
  {
    name: "forms-retention-purge",
    description:
      "Delete form submissions past their retention window (and soft-deleted submissions past the grace period). Bounded per run; a submission's retention_until is set when it is written.",
    defaultPattern: "30 3 * * *",
    dryRunDefault: true,
  },
  {
    name: "comms-scheduled-scan",
    description:
      "Replay comms sends whose deliverAt has passed (RFC-COMMS-003): one minute of granularity, bounded per tick so a backlog drains across ticks.",
    defaultPattern: "* * * * *",
    // Platform policy: a new schedule must not act merely by being deployed. The operator enables
    // it once, and until then scheduled sends queue up instead of firing.
    dryRunDefault: true,
  },
  {
    name: "comms-digest-flush",
    description:
      "Group buffered digest items whose window has closed and send one message per group (RFC-COMMS-003b). Bounded per tick; dry-run by default like every schedule.",
    defaultPattern: "* * * * *",
    dryRunDefault: true,
  },
  {
    name: "evidence-chain-verify",
    description:
      "Walk every tenant's tamper-evident audit chain from sequence 1 and report the first break (SRV-DO-03). Read-only: even in dry-run it verifies and logs the first mismatch, because there is nothing to act on.",
    defaultPattern: "0 5 * * *",
    dryRunDefault: true,
  },
  {
    name: "workflows-resume",
    description:
      "Advance workflow runs whose `next_step_at` has passed (RFC-WORKFLOW-002 §5): bounded per tick, oldest deadline first. Dry-run by default, like every schedule — a deployed runner does not start moving runs until an operator enables it.",
    defaultPattern: "* * * * *",
    dryRunDefault: true,
  },
  {
    name: "workflows-retention",
    description:
      "Delete terminal workflow runs (and their event timeline) older than WORKFLOW_RUN_RETENTION_DAYS (default 90). Bounded per run; dry-run by default, so a deployment cannot delete history until an operator enables it.",
    defaultPattern: "20 4 * * *",
    dryRunDefault: true,
  },
  {
    name: "auth-lifecycle-attempts-retention",
    description:
      "Delete terminal auth lifecycle attempts (`finalized`/`failed`) whose terminal transition is older than AUTH_LIFECYCLE_ATTEMPT_RETENTION_DAYS (default 90). Bounded per run; open attempts (`pending`/`provider_applied`) are never eligible. The evidence chain is the audit record, so this only bounds the intent table. Dry-run by default: a dry run reports how many rows would be deleted; enabling the schedule is the operator's decision.",
    defaultPattern: "40 4 * * *",
    dryRunDefault: true,
  },
  {
    // The scheduled form of the console's "Apply retention now": same service, same orphan rule, every tenant that has
    // replay. Daily off-peak by default; dry by default because this one deletes recordings and the platform rule is
    // that a new schedule must not act merely by being deployed. Enabling it is the owner's decision, taken on the
    // schedules surface, and the dry-run counts are what that decision is made on.
    name: "replay-retention-sweep",
    description:
      "Run every tenant's replay retention: remove chunks past the window or over the storage cap, and remove orphaned sessions whose sampled chunks are all missing from the object store (a `present` or `unavailable` probe keeps the session). Runs daily at 04:30 so an operator can review the dry-run counts without a two-minute log stream. Dry-run by default (platform rule): the owner enables it from the schedules surface, so a deployment cannot delete a single recording before that decision.",
    defaultPattern: "30 4 * * *",
    retiredDefaultPatterns: ["*/2 * * * *"],
    dryRunDefault: true,
  },
];

/** What a handler receives: the switch an operator controls, plus nothing else. */
export type ScheduleContext = { dryRun: boolean };

/** What a handler reports back; `items` is whatever "how much did this touch" means for that job. */
export type ScheduleResult = { items: number; dryRun: boolean };

export type ScheduleHandler = (ctx: ScheduleContext) => Promise<ScheduleResult>;
