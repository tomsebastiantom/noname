/**
 * Tenant purge as a resumable saga (`SRV-ID-07`).
 *
 * The old purge was a straight sequence: delete documents → delete the IdP org → delete the control rows. Two problems came with that:
 * a failure after `deleteZitadelOrg` left an org that no longer existed in the IdP but still owned rows (and the retry then failed on the
 * missing org), and the documents delete had no progress record, so a crash mid-table started again from zero — on the largest table in the
 * system.
 *
 * This module is the runner. It reads and writes a `purge_state` document, claims each step conditionally (so two concurrent purges cannot
 * both start), deletes documents in batches with progress recorded between them, and treats "the IdP org is already gone" as success —
 * which is what un-sticks a purge that died after the irreversible step. The steps are idempotent by construction: every one of them can be
 * re-run against a half-finished purge. The wiring (drizzle, ZITADEL, audit) lives in the composition root; the order and the state machine
 * live here, where they can be tested.
 */

import type { PurgeStateDto } from "@noname/contracts";

export const PURGE_STEPS = ["documents", "idp", "provisioning", "directory"] as const;

export type PurgeStep = (typeof PURGE_STEPS)[number];
export type PurgeStepState = PurgeStateDto["steps"][PurgeStep];

/**
 * The state is the wire shape. It was a second declaration of the same fields, and the two had already drifted (`documentsAfterId` was
 * nullable only in the contract) — the SHD-01 lesson, applied here: derive the type from the schema instead of restating it.
 */
export type PurgeState = PurgeStateDto;

export function initialPurgeState(now: Date): PurgeState {
  return {
    steps: { documents: "pending", idp: "pending", provisioning: "pending", directory: "pending" },
    startedAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

/** The work a control-plane step does inside one transaction. */
export interface PurgeTransaction {
  deleteProvisioning(orgId: string): Promise<void>;
  deleteDirectory(orgId: string): Promise<void>;
  writeState(orgId: string, state: PurgeState): Promise<void>;
}

export interface PurgeSagaDeps {
  now(): Date;
  readState(orgId: string): Promise<PurgeState | null>;
  writeState(orgId: string, state: PurgeState): Promise<void>;
  /**
   * Claim a step: set it to `running` only if it is `pending` or `failed`, in one conditional update.
   * Returns false when another runner (or a finished step) owns it, so a duplicate purge exits instead of racing.
   */
  claimStep(orgId: string, step: PurgeStep): Promise<boolean>;
  /** Delete one batch of the tenant's documents after `afterId` (ordered by id). Returns the last id seen. */
  deleteDocumentsBatch(
    orgId: string,
    afterId: string | null,
    limit: number,
  ): Promise<{ deleted: number; lastId: string | null }>;
  /** Delete the ZITADEL org. `isGone` decides whether a thrown error means "already absent" (404/410) → success. */
  deleteIdpOrg(orgId: string): Promise<void>;
  isGone(error: unknown): boolean;
  /** Delete and record `done` in **one** transaction, so a crash between them cannot leave the two disagreeing. */
  withTransaction<T>(orgId: string, work: (tx: PurgeTransaction) => Promise<T>): Promise<T>;
  /** Written **before** the directory row is removed, so the evidence outlives the row it describes. */
  audit(input: { orgId: string; actorId: string; slug: string }): Promise<void>;
  slug(orgId: string): Promise<string>;
}

export interface PurgeOptions {
  batchSize?: number;
}

/**
 * Run (or resume) the purge. Returns the final state; throws only after the failing step has been recorded, so a caller can report where it
 * stopped instead of guessing.
 */
export async function runPurgeSaga(
  orgId: string,
  actorId: string,
  deps: PurgeSagaDeps,
  options: PurgeOptions = {},
): Promise<PurgeState> {
  const batchSize = options.batchSize ?? 5_000;
  let state = (await deps.readState(orgId)) ?? initialPurgeState(deps.now());

  for (const step of PURGE_STEPS) {
    if (state.steps[step] === "done") continue;

    const claimed = await deps.claimStep(orgId, step);
    if (!claimed) {
      // Another runner owns this step (or a concurrent purge finished it). Stop here rather than duplicating the work.
      return (await deps.readState(orgId)) ?? state;
    }

    try {
      if (step === "documents") {
        let afterId = state.documentsAfterId ?? null;
        let deletedTotal = state.documentsDeleted ?? 0;
        for (;;) {
          const batch = await deps.deleteDocumentsBatch(orgId, afterId, batchSize);
          deletedTotal += batch.deleted;
          afterId = batch.lastId;
          // Progress between batches: a crash resumes at the last recorded id instead of re-scanning the table.
          state = {
            ...state,
            steps: { ...state.steps, documents: "running" },
            documentsDeleted: deletedTotal,
            ...(afterId === null ? {} : { documentsAfterId: afterId }),
            updatedAt: deps.now().toISOString(),
          };
          await deps.writeState(orgId, state);
          if (batch.deleted < batchSize) break;
        }
      } else if (step === "idp") {
        try {
          await deps.deleteIdpOrg(orgId);
        } catch (cause) {
          // Already gone is success: this is exactly the state a purge that died after this step leaves behind.
          if (!deps.isGone(cause)) throw cause;
        }
      } else if (step === "provisioning") {
        const done: PurgeState = {
          ...state,
          steps: { ...state.steps, provisioning: "done" },
          updatedAt: deps.now().toISOString(),
        };
        await deps.withTransaction(orgId, async (tx) => {
          await tx.deleteProvisioning(orgId);
          await tx.writeState(orgId, done);
        });
        state = done;
        continue;
      } else if (step === "directory") {
        const done: PurgeState = {
          ...state,
          steps: { ...state.steps, directory: "done" },
          updatedAt: deps.now().toISOString(),
        };
        const slug = await deps.slug(orgId);
        await deps.withTransaction(orgId, async (tx) => {
          // Order: audit, then record `done`, then delete. Writing the state after the delete would update zero rows (the row is what
          // holds it). The audit goes through the evidence service's own client, not this transaction — it is written *before* the delete,
          // so a rollback can duplicate a record but can never lose one.
          await deps.audit({ orgId, actorId, slug });
          await tx.writeState(orgId, done);
          await tx.deleteDirectory(orgId);
        });
        state = done;
        continue;
      }

      state = {
        ...state,
        steps: { ...state.steps, [step]: "done" },
        updatedAt: deps.now().toISOString(),
      };
      await deps.writeState(orgId, state);
    } catch (cause) {
      state = {
        ...state,
        steps: { ...state.steps, [step]: "failed" },
        lastError: cause instanceof Error ? cause.message : String(cause),
        updatedAt: deps.now().toISOString(),
      };
      await deps.writeState(orgId, state).catch(() => undefined);
      throw cause;
    }
  }

  return state;
}

/** True when every step finished — the only state in which the tenant is gone. */
export function purgeComplete(state: PurgeState | null): boolean {
  return state !== null && PURGE_STEPS.every((step) => state.steps[step] === "done");
}
