import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../../drizzle";
import { DomainError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import {
  DEFAULT_MAX_RUN_DEPTH,
  deriveEffectiveCapabilities,
  type LiveRevocationCheck,
  runSnapshotAllows,
} from "./authority";
import {
  type BudgetEnvelopeRow,
  type BudgetReservationRow,
  budgetEnvelopes,
  budgetLedger,
  budgetReservations,
  type RunRefRow,
  runRefs,
} from "./schema";
import {
  ACTOR_AGENT_KINDS,
  type BudgetReservationResult,
  type ConsumeBudgetInput,
  type CreateChildBudgetEnvelopeInput,
  type CreateRootBudgetEnvelopeInput,
  type CreateRunRefInput,
  type ReleaseBudgetInput,
  type ReserveBudgetInput,
  RUN_CHANNELS,
  RUN_KINDS,
  type RunCapabilityDecision,
} from "./types";

type RunTx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * A Drizzle transaction/executor for callers (D/C) that need run creation and the first budget
 * reservation in one transaction. Pass the `tx` from `db.transaction(...)` to the `*Tx` helpers.
 */
export type RunTreeTransaction = RunTx;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function runTreeError(
  code: string,
  message: string,
  httpStatus: 400 | 403 | 404 | 409 | 500 = 400,
  details?: Record<string, unknown>,
): DomainError {
  return new DomainError(message, code, httpStatus, details);
}

function assertUuid(value: string, field: string): string {
  if (!UUID.test(value)) {
    throw runTreeError("RUN_TREE_INVALID_ID", `${field} must be a UUID`, 400, { field });
  }
  return value;
}

function assertNonNegativeInteger(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw runTreeError("BUDGET_INVALID_AMOUNT", `${field} must be a non-negative integer`, 400, {
      field,
      value,
    });
  }
  return value;
}

function assertLimit(value: number, field: string): number {
  return assertNonNegativeInteger(value, field);
}

function assertChannel(channel: string): void {
  if (!(RUN_CHANNELS as readonly string[]).includes(channel)) {
    throw runTreeError("RUN_TREE_INVALID_CHANNEL", `Unknown run channel: ${channel}`);
  }
}

function assertKind(kind: string): void {
  if (!(RUN_KINDS as readonly string[]).includes(kind)) {
    throw runTreeError("RUN_TREE_INVALID_KIND", `Unknown run kind: ${kind}`);
  }
}

function assertAgentKind(kind: string | null | undefined): void {
  if (
    kind !== null &&
    kind !== undefined &&
    !(ACTOR_AGENT_KINDS as readonly string[]).includes(kind)
  ) {
    throw runTreeError("RUN_TREE_INVALID_AGENT_KIND", `Unknown actor agent kind: ${kind}`);
  }
}

function budgetConflict(message: string, details?: Record<string, unknown>): DomainError {
  return runTreeError("BUDGET_EXCEEDED", message, 409, details);
}

/**
 * Unique violations can be wrapped by the driver/Drizzle. Map them to typed domain conflicts when
 * they surface on caller-supplied ids instead of leaking a raw driver error.
 */
function isUniqueViolation(cause: unknown): boolean {
  let current: unknown = cause;
  for (let depth = 0; depth < 5 && current !== null && current !== undefined; depth += 1) {
    if (typeof current !== "object") return false;
    const record = current as { code?: unknown; cause?: unknown };
    if (record.code === "23505") return true;
    current = record.cause;
  }
  return false;
}

async function insertEnvelope(
  tx: RunTx,
  input: {
    orgId: string;
    runId: string;
    parent: BudgetEnvelopeRow | null;
    tokenLimit: number;
    costLimitMicros: number;
    costLimitIsSet: boolean;
  },
): Promise<BudgetEnvelopeRow> {
  if (input.parent) {
    if (input.tokenLimit > input.parent.tokenLimit) {
      throw runTreeError(
        "BUDGET_CHILD_LIMIT_EXCEEDS_PARENT",
        "A child envelope cannot have a larger token limit than its parent",
        400,
        { parentEnvelopeId: input.parent.id, tokenLimit: input.tokenLimit },
      );
    }
    if (
      input.costLimitIsSet &&
      input.parent.costLimitMicros !== null &&
      input.costLimitMicros > input.parent.costLimitMicros
    ) {
      throw runTreeError(
        "BUDGET_CHILD_LIMIT_EXCEEDS_PARENT",
        "A child envelope cannot have a larger cost limit than its parent",
        400,
        { parentEnvelopeId: input.parent.id, costLimitMicros: input.costLimitMicros },
      );
    }
  }
  let row: BudgetEnvelopeRow | undefined;
  try {
    [row] = await tx
      .insert(budgetEnvelopes)
      .values({
        orgId: input.orgId,
        runId: input.runId,
        parentEnvelopeId: input.parent?.id ?? null,
        tokenLimit: input.tokenLimit,
        costLimitMicros: input.costLimitIsSet ? input.costLimitMicros : null,
      })
      .returning();
  } catch (cause) {
    if (isUniqueViolation(cause)) {
      throw runTreeError("BUDGET_ENVELOPE_EXISTS", "Run already has a budget envelope", 409, {
        runId: input.runId,
      });
    }
    throw cause;
  }
  if (!row)
    throw runTreeError("BUDGET_ENVELOPE_INSERT_FAILED", "Budget envelope insert failed", 500);
  return row;
}

async function loadEnvelopeByRun(
  tx: RunTx,
  orgId: string,
  runId: string,
): Promise<BudgetEnvelopeRow | null> {
  const [row] = await tx
    .select()
    .from(budgetEnvelopes)
    .where(and(eq(budgetEnvelopes.orgId, orgId), eq(budgetEnvelopes.runId, runId)))
    .limit(1);
  return row ?? null;
}

async function loadEnvelopeById(
  tx: RunTx,
  orgId: string,
  envelopeId: string,
): Promise<BudgetEnvelopeRow | null> {
  const [row] = await tx
    .select()
    .from(budgetEnvelopes)
    .where(and(eq(budgetEnvelopes.orgId, orgId), eq(budgetEnvelopes.id, envelopeId)))
    .limit(1);
  return row ?? null;
}

async function loadReservation(
  tx: RunTx,
  orgId: string,
  reservationId: string,
): Promise<BudgetReservationRow | null> {
  const [row] = await tx
    .select()
    .from(budgetReservations)
    .where(and(eq(budgetReservations.orgId, orgId), eq(budgetReservations.id, reservationId)))
    .limit(1);
  return row ?? null;
}

async function findReservationByKey(
  tx: RunTx,
  orgId: string,
  envelopeId: string,
  idempotencyKey: string,
): Promise<BudgetReservationRow | null> {
  const [row] = await tx
    .select()
    .from(budgetReservations)
    .where(
      and(
        eq(budgetReservations.orgId, orgId),
        eq(budgetReservations.envelopeId, envelopeId),
        eq(budgetReservations.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Lock the root envelope and return the full chain root → leaf with the latest totals.
 *
 * Every budget mutation in a tree takes this same lock first, so concurrent reserves and releases
 * on siblings serialize on one row instead of racing between read and update. The parent pointers
 * are immutable after creation, so the chain discovered before the lock is still the chain.
 */
async function lockAndLoadChain(
  tx: RunTx,
  orgId: string,
  leaf: BudgetEnvelopeRow,
): Promise<BudgetEnvelopeRow[]> {
  const chain: BudgetEnvelopeRow[] = [];
  const seen = new Set<string>();
  let current: BudgetEnvelopeRow | undefined = leaf;
  while (current) {
    if (current.orgId !== orgId) {
      throw runTreeError(
        "BUDGET_CROSS_ORG_ENVELOPE",
        "Budget envelope belongs to another org",
        403,
      );
    }
    if (seen.has(current.id)) {
      throw runTreeError("BUDGET_ENVELOPE_CYCLE", "Budget envelope parent chain is cyclic", 409);
    }
    seen.add(current.id);
    chain.push(current);
    if (!current.parentEnvelopeId) break;
    const [parent] = await tx
      .select()
      .from(budgetEnvelopes)
      .where(eq(budgetEnvelopes.id, current.parentEnvelopeId))
      .limit(1);
    if (!parent) {
      throw runTreeError(
        "BUDGET_PARENT_ENVELOPE_MISSING",
        "Budget envelope parent is missing",
        409,
      );
    }
    current = parent;
  }
  const root = chain[chain.length - 1];
  if (!root) {
    throw runTreeError("BUDGET_ENVELOPE_NOT_FOUND", "Budget envelope not found", 404);
  }
  // Lock root first, then re-read the chain: every writer locks the root, so the refreshed rows
  // are stable while this transaction owns the lock.
  await tx
    .select({ id: budgetEnvelopes.id })
    .from(budgetEnvelopes)
    .where(eq(budgetEnvelopes.id, root.id))
    .for("update");
  const rootFirst = chain.map((entry) => entry.id).reverse();
  const rows = await tx
    .select()
    .from(budgetEnvelopes)
    .where(inArray(budgetEnvelopes.id, rootFirst))
    .for("update");
  const byId = new Map(rows.map((row) => [row.id, row]));
  const refreshed: BudgetEnvelopeRow[] = [];
  for (const id of rootFirst) {
    const row = byId.get(id);
    if (!row) {
      throw runTreeError(
        "BUDGET_ENVELOPE_MISSING_AFTER_LOCK",
        "Budget envelope disappeared while locked",
        409,
      );
    }
    refreshed.push(row);
  }
  return refreshed;
}

function validateBudgetLimit(
  tokenLimit: number,
  costLimitMicros: number | null | undefined,
): {
  tokenLimit: number;
  costLimitMicros: number;
  costLimitIsSet: boolean;
} {
  const token = assertLimit(tokenLimit, "tokenLimit");
  const costLimitIsSet = costLimitMicros !== null && costLimitMicros !== undefined;
  const cost = costLimitIsSet ? assertLimit(costLimitMicros as number, "costLimitMicros") : 0;
  return { tokenLimit: token, costLimitMicros: cost, costLimitIsSet };
}

/**
 * Create the run-tree row for a workflow or agent run inside an existing transaction.
 *
 * The caller supplies the run's public id when it already exists (`workflow_runs.id` /
 * `agent_tasks.id`). Parent validation, the depth cap, actor inheritance and the authority snapshot
 * all happen here, so the worker and runner never invent a second context. A parent whose snapshot
 * is NULL (an old run) fails closed. Callers that also want the first reservation in the same
 * transaction use this function plus `reserveBudgetTx`.
 */
export async function createRunRefTx(tx: RunTx, input: CreateRunRefInput): Promise<RunRefRow> {
  assertKind(input.kind);
  assertChannel(input.actor.channel);
  assertAgentKind(input.actor.agent?.kind);
  const id = input.id === undefined ? randomUUID() : assertUuid(input.id, "id");
  const parentRunId =
    input.parentRunId === null || input.parentRunId === undefined
      ? null
      : assertUuid(input.parentRunId, "parentRunId");
  const registeredAgentId = input.registeredAgentId
    ? assertUuid(input.registeredAgentId, "registeredAgentId")
    : null;
  const maxDepth = input.maxDepth ?? DEFAULT_MAX_RUN_DEPTH;
  if (!Number.isInteger(maxDepth) || maxDepth < 0) {
    throw runTreeError("RUN_TREE_INVALID_MAX_DEPTH", "maxDepth must be a non-negative integer");
  }
  if (maxDepth > DEFAULT_MAX_RUN_DEPTH) {
    throw runTreeError(
      "RUN_TREE_MAX_DEPTH_WIDENING",
      `maxDepth cannot exceed the shared cap ${DEFAULT_MAX_RUN_DEPTH}`,
      400,
      { maxDepth, cap: DEFAULT_MAX_RUN_DEPTH },
    );
  }
  if (input.authority.permissionOf === undefined) {
    throw runTreeError("RUN_TREE_AUTHORITY_INPUT_MISSING", "permissionOf is required", 400);
  }

  let parent: RunRefRow | null = null;
  if (parentRunId) {
    const [parentRow] = await tx
      .select()
      .from(runRefs)
      .where(and(eq(runRefs.id, parentRunId), eq(runRefs.orgId, input.orgId)))
      .limit(1);
    // Missing and cross-org parents get the same not-found answer: no existence oracle for
    // caller-supplied ids.
    if (!parentRow) {
      throw runTreeError("RUN_TREE_PARENT_NOT_FOUND", "Parent run not found", 404, { parentRunId });
    }
    if (parentRow.rootRunId !== parentRow.id) {
      const [root] = await tx
        .select()
        .from(runRefs)
        .where(and(eq(runRefs.id, parentRow.rootRunId), eq(runRefs.orgId, input.orgId)))
        .limit(1);
      if (!root) {
        throw runTreeError(
          "RUN_TREE_ROOT_MISMATCH",
          "Parent run's root does not belong to the same organization",
          409,
          { parentRunId, rootRunId: parentRow.rootRunId },
        );
      }
    }
    parent = parentRow;
  }

  const depth = parent ? parent.depth + 1 : 0;
  if (depth > maxDepth) {
    throw runTreeError("RUN_TREE_DEPTH_EXCEEDED", `Run depth cap ${maxDepth} reached`, 409, {
      parentRunId,
      depth,
      maxDepth,
    });
  }

  let userId = input.actor.userId ?? null;
  let agentKind = input.actor.agent?.kind ?? null;
  let agentId = input.actor.agent?.id ?? null;
  let grantId = input.actor.grantId ?? null;
  if (parent) {
    if (
      input.actor.userId !== undefined &&
      input.actor.userId !== null &&
      input.actor.userId !== parent.actorUserId
    ) {
      throw runTreeError(
        "RUN_TREE_USER_CHANGE",
        "A child run cannot change the delegating user",
        403,
        { parentRunId, parentUserId: parent.actorUserId, userId },
      );
    }
    // A child inherits the delegating user, including a null one: it can never add a user.
    userId = parent.actorUserId;
    if (input.actor.agent !== undefined && input.actor.agent !== null) {
      // actor.agent is one identity: use both fields from it or inherit both from the parent.
      agentKind = input.actor.agent.kind;
      agentId = input.actor.agent.id ?? null;
    } else {
      agentKind = parent.actorAgentKind;
      agentId = parent.actorAgentId;
    }
    if (
      input.actor.grantId !== undefined &&
      input.actor.grantId !== null &&
      input.actor.grantId !== parent.grantId
    ) {
      throw runTreeError(
        "RUN_TREE_GRANT_CHANGE",
        "A child run cannot change the grant identity",
        403,
        { parentRunId, parentGrantId: parent.grantId, grantId: input.actor.grantId },
      );
    }
    grantId = parent.grantId;
  }

  const authority = parent
    ? deriveEffectiveCapabilities({
        parentCapabilities: parent.effectiveCaps,
        catalogueCapabilities: input.authority.catalogueCapabilities,
        userPermissions: input.authority.userPermissions,
        channelCapabilities: input.authority.channelCapabilities,
        permissionOf: input.authority.permissionOf,
      })
    : deriveEffectiveCapabilities({
        grantCapabilities: input.authority.grantCapabilities,
        catalogueCapabilities: input.authority.catalogueCapabilities,
        userPermissions: input.authority.userPermissions,
        channelCapabilities: input.authority.channelCapabilities,
        permissionOf: input.authority.permissionOf,
      });
  if (!authority.ok) {
    if (authority.reason === "parent_snapshot_missing") {
      throw runTreeError(
        "RUN_TREE_PARENT_SNAPSHOT_MISSING",
        "Parent run has no authority snapshot; refusing a child (fail closed)",
        403,
        { parentRunId },
      );
    }
    throw runTreeError(
      "RUN_TREE_ROOT_GRANT_MISSING",
      "A root run requires an explicit authority grant",
      403,
    );
  }

  let budgetValues:
    | {
        tokenLimit: number;
        costLimitMicros: number;
        costLimitIsSet: boolean;
      }
    | undefined;
  if (input.budget) {
    budgetValues = validateBudgetLimit(input.budget.tokenLimit, input.budget.costLimitMicros);
  }
  let parentEnvelope: BudgetEnvelopeRow | null = null;
  if (parent && budgetValues) {
    parentEnvelope = await loadEnvelopeByRun(tx, input.orgId, parent.id);
    if (!parentEnvelope) {
      throw runTreeError(
        "BUDGET_PARENT_ENVELOPE_MISSING",
        "A child run cannot create an envelope before its parent has one",
        409,
        { parentRunId: parent.id },
      );
    }
  }

  let row: RunRefRow | undefined;
  try {
    [row] = await tx
      .insert(runRefs)
      .values({
        id,
        orgId: input.orgId,
        kind: input.kind,
        rootRunId: parent ? parent.rootRunId : id,
        parentRunId,
        depth,
        agentType: input.agentType ?? null,
        registeredAgentId,
        actorUserId: userId,
        actorAgentKind: agentKind,
        actorAgentId: agentId,
        grantId,
        channel: input.actor.channel,
        effectiveCaps: authority.capabilities,
      })
      .returning();
  } catch (cause) {
    if (isUniqueViolation(cause)) {
      throw runTreeError("RUN_TREE_ID_CONFLICT", "Run ref id already exists", 409, { id });
    }
    throw cause;
  }
  if (!row) throw runTreeError("RUN_TREE_INSERT_FAILED", "Run ref insert failed", 500);

  if (budgetValues) {
    if (parent) {
      if (!parentEnvelope) {
        throw runTreeError("BUDGET_PARENT_ENVELOPE_MISSING", "Parent envelope not found", 409, {
          parentRunId: parent.id,
        });
      }
      await insertEnvelope(tx, {
        orgId: input.orgId,
        runId: id,
        parent: parentEnvelope,
        ...budgetValues,
      });
    } else {
      await insertEnvelope(tx, {
        orgId: input.orgId,
        runId: id,
        parent: null,
        ...budgetValues,
      });
    }
  }

  return row;
}

export async function createRunRef(db: Database, input: CreateRunRefInput): Promise<RunRefRow> {
  return db.transaction((tx) => createRunRefTx(tx, input));
}

export async function getRunRef(
  db: Database,
  orgId: string,
  runId: string,
): Promise<RunRefRow | null> {
  if (!UUID.test(runId)) return null;
  const [row] = await db
    .select()
    .from(runRefs)
    .where(and(eq(runRefs.orgId, orgId), eq(runRefs.id, runId)))
    .limit(1);
  return row ?? null;
}

export async function createRootBudgetEnvelopeTx(
  tx: RunTx,
  input: CreateRootBudgetEnvelopeInput,
): Promise<BudgetEnvelopeRow> {
  const limits = validateBudgetLimit(input.tokenLimit, input.costLimitMicros);
  const runId = assertUuid(input.runId, "runId");
  const [run] = await tx
    .select()
    .from(runRefs)
    .where(and(eq(runRefs.orgId, input.orgId), eq(runRefs.id, runId)))
    .limit(1);
  if (!run) throw runTreeError("RUN_TREE_RUN_NOT_FOUND", "Run not found", 404, { runId });
  if (run.parentRunId !== null) {
    throw runTreeError(
      "BUDGET_ROOT_ENVELOPE_ON_CHILD",
      "A child run's envelope must link to its parent envelope",
      400,
      { runId },
    );
  }
  const existing = await loadEnvelopeByRun(tx, input.orgId, runId);
  if (existing) {
    throw runTreeError("BUDGET_ENVELOPE_EXISTS", "Run already has a budget envelope", 409, {
      runId,
    });
  }
  return insertEnvelope(tx, { orgId: input.orgId, runId, parent: null, ...limits });
}

export async function createRootBudgetEnvelope(
  db: Database,
  input: CreateRootBudgetEnvelopeInput,
): Promise<BudgetEnvelopeRow> {
  return db.transaction((tx) => createRootBudgetEnvelopeTx(tx, input));
}

export async function createChildBudgetEnvelopeTx(
  tx: RunTx,
  input: CreateChildBudgetEnvelopeInput,
): Promise<BudgetEnvelopeRow> {
  const limits = validateBudgetLimit(input.tokenLimit, input.costLimitMicros);
  const runId = assertUuid(input.runId, "runId");
  const [run] = await tx
    .select()
    .from(runRefs)
    .where(and(eq(runRefs.orgId, input.orgId), eq(runRefs.id, runId)))
    .limit(1);
  if (!run) throw runTreeError("RUN_TREE_RUN_NOT_FOUND", "Run not found", 404, { runId });
  if (!run.parentRunId) {
    throw runTreeError(
      "BUDGET_CHILD_ENVELOPE_ON_ROOT",
      "A root run gets a root envelope, not a child envelope",
      400,
      { runId },
    );
  }
  const parentEnvelope = await loadEnvelopeByRun(tx, input.orgId, run.parentRunId);
  if (!parentEnvelope) {
    throw runTreeError("BUDGET_PARENT_ENVELOPE_MISSING", "Parent run has no budget envelope", 409, {
      parentRunId: run.parentRunId,
    });
  }
  if (input.parentEnvelopeId && input.parentEnvelopeId !== parentEnvelope.id) {
    throw runTreeError(
      "BUDGET_PARENT_ENVELOPE_MISMATCH",
      "The supplied parent envelope is not the parent run's envelope",
      409,
      { parentEnvelopeId: input.parentEnvelopeId, expected: parentEnvelope.id },
    );
  }
  const existing = await loadEnvelopeByRun(tx, input.orgId, runId);
  if (existing) {
    throw runTreeError("BUDGET_ENVELOPE_EXISTS", "Run already has a budget envelope", 409, {
      runId,
    });
  }
  return insertEnvelope(tx, {
    orgId: input.orgId,
    runId,
    parent: parentEnvelope,
    ...limits,
  });
}

export async function createChildBudgetEnvelope(
  db: Database,
  input: CreateChildBudgetEnvelopeInput,
): Promise<BudgetEnvelopeRow> {
  return db.transaction((tx) => createChildBudgetEnvelopeTx(tx, input));
}

export async function getBudgetEnvelope(
  db: Database,
  input: { orgId: string; runId: string },
): Promise<BudgetEnvelopeRow | null> {
  if (!UUID.test(input.runId)) return null;
  const [row] = await db
    .select()
    .from(budgetEnvelopes)
    .where(and(eq(budgetEnvelopes.orgId, input.orgId), eq(budgetEnvelopes.runId, input.runId)))
    .limit(1);
  return row ?? null;
}

export async function reserveBudgetTx(
  tx: RunTx,
  input: ReserveBudgetInput,
): Promise<BudgetReservationResult> {
  const runId = assertUuid(input.runId, "runId");
  const tokens = assertNonNegativeInteger(input.tokens, "tokens");
  const costMicros = assertNonNegativeInteger(input.costMicros ?? 0, "costMicros");
  const idempotencyKey = input.idempotencyKey.trim();
  if (!idempotencyKey) {
    throw runTreeError("BUDGET_IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey is required");
  }
  if (idempotencyKey.length > 200) {
    throw runTreeError("BUDGET_IDEMPOTENCY_KEY_TOO_LONG", "idempotencyKey is too long", 400);
  }
  if (tokens === 0 && costMicros === 0) {
    throw runTreeError("BUDGET_INVALID_AMOUNT", "A reservation must request tokens or cost");
  }
  const envelope = await loadEnvelopeByRun(tx, input.orgId, runId);
  if (!envelope) {
    throw runTreeError("BUDGET_ENVELOPE_NOT_FOUND", "Run has no budget envelope", 404, { runId });
  }
  const chain = await lockAndLoadChain(tx, input.orgId, envelope);
  const existing = await findReservationByKey(tx, input.orgId, envelope.id, idempotencyKey);
  if (existing) {
    if (existing.tokensReserved !== tokens || existing.costReservedMicros !== costMicros) {
      throw runTreeError(
        "BUDGET_IDEMPOTENCY_CONFLICT",
        "Idempotency key was already used with a different reservation amount",
        409,
        { reservationId: existing.id },
      );
    }
    if (existing.status !== "held") {
      throw runTreeError(
        "BUDGET_RESERVATION_ALREADY_SETTLED",
        `Reservation with this idempotency key is already ${existing.status}`,
        409,
        { reservationId: existing.id, status: existing.status },
      );
    }
    return { reservation: existing, replayed: true };
  }
  for (const row of chain) {
    const tokenAvailable = row.tokenLimit - row.tokenReserved - row.tokenSpent;
    if (tokens > tokenAvailable) {
      throw budgetConflict(
        `Insufficient token budget on envelope ${row.id} (requested ${tokens}, available ${tokenAvailable})`,
        { envelopeId: row.id, runId: input.runId, requested: tokens, available: tokenAvailable },
      );
    }
    if (row.costLimitMicros !== null) {
      const costAvailable = row.costLimitMicros - row.costReservedMicros - row.costSpentMicros;
      if (costMicros > costAvailable) {
        throw budgetConflict(
          `Insufficient cost budget on envelope ${row.id} (requested ${costMicros}, available ${costAvailable})`,
          {
            envelopeId: row.id,
            runId: input.runId,
            requested: costMicros,
            available: costAvailable,
          },
        );
      }
    }
  }
  const now = new Date();
  for (const row of chain) {
    await tx
      .update(budgetEnvelopes)
      .set({
        tokenReserved: row.tokenReserved + tokens,
        costReservedMicros: row.costReservedMicros + costMicros,
        updatedAt: now,
      })
      .where(eq(budgetEnvelopes.id, row.id));
  }
  const [reservation] = await tx
    .insert(budgetReservations)
    .values({
      orgId: input.orgId,
      envelopeId: envelope.id,
      runId,
      idempotencyKey,
      tokensReserved: tokens,
      costReservedMicros: costMicros,
      provider: input.provider ?? null,
      model: input.model ?? null,
      ref: input.ref ?? null,
    })
    .returning();
  if (!reservation) {
    throw runTreeError("BUDGET_RESERVATION_INSERT_FAILED", "Budget reservation insert failed", 500);
  }
  await tx.insert(budgetLedger).values(
    chain.map((row) => ({
      orgId: input.orgId,
      envelopeId: row.id,
      runId,
      reservationId: reservation.id,
      kind: "reserve" as const,
      tokens,
      costMicros,
      provider: input.provider ?? null,
      model: input.model ?? null,
      ref: input.ref ?? null,
    })),
  );
  return { reservation, replayed: false };
}

export async function reserveBudget(
  db: Database,
  input: ReserveBudgetInput,
): Promise<BudgetReservationResult> {
  return db.transaction((tx) => reserveBudgetTx(tx, input));
}

export async function consumeBudgetTx(
  tx: RunTx,
  input: ConsumeBudgetInput,
): Promise<BudgetReservationResult> {
  const reservationId = assertUuid(input.reservationId, "reservationId");
  const tokens = assertNonNegativeInteger(input.tokens, "tokens");
  const costMicros = assertNonNegativeInteger(input.costMicros ?? 0, "costMicros");
  const initial = await loadReservation(tx, input.orgId, reservationId);
  if (!initial) {
    throw runTreeError("BUDGET_RESERVATION_NOT_FOUND", "Budget reservation not found", 404, {
      reservationId,
    });
  }
  const envelope = await loadEnvelopeById(tx, input.orgId, initial.envelopeId);
  if (!envelope) {
    throw runTreeError("BUDGET_ENVELOPE_NOT_FOUND", "Reservation's envelope not found", 404);
  }
  const chain = await lockAndLoadChain(tx, input.orgId, envelope);
  const [reservation] = await tx
    .select()
    .from(budgetReservations)
    .where(and(eq(budgetReservations.orgId, input.orgId), eq(budgetReservations.id, reservationId)))
    .for("update");
  if (!reservation) {
    throw runTreeError("BUDGET_RESERVATION_NOT_FOUND", "Budget reservation not found", 404, {
      reservationId,
    });
  }
  if (reservation.status === "consumed") {
    if (reservation.tokensConsumed !== tokens || reservation.costConsumedMicros !== costMicros) {
      throw runTreeError(
        "BUDGET_RESERVATION_ALREADY_SETTLED",
        "Reservation was already consumed with a different amount",
        409,
        { reservationId },
      );
    }
    return { reservation, replayed: true };
  }
  if (reservation.status === "released") {
    throw runTreeError(
      "BUDGET_RESERVATION_RELEASED",
      "Reservation was released; it cannot be consumed",
      409,
      { reservationId },
    );
  }
  const heldTokens = reservation.tokensReserved;
  const heldCost = reservation.costReservedMicros;
  for (const row of chain) {
    const nextReserved = row.tokenReserved - heldTokens;
    const nextSpent = row.tokenSpent + tokens;
    if (nextReserved < 0) {
      throw runTreeError(
        "BUDGET_ENVELOPE_INVARIANT",
        "Envelope reserved total is below the held reservation",
        409,
        { envelopeId: row.id, reservationId },
      );
    }
    if (nextReserved + nextSpent > row.tokenLimit) {
      throw budgetConflict(`Actual usage exceeds the token limit on envelope ${row.id}`, {
        envelopeId: row.id,
        reservationId,
        requested: tokens,
      });
    }
    const nextCostReserved = row.costReservedMicros - heldCost;
    const nextCostSpent = row.costSpentMicros + costMicros;
    if (nextCostReserved < 0) {
      throw runTreeError(
        "BUDGET_ENVELOPE_INVARIANT",
        "Envelope cost reserved total is below the held reservation",
        409,
        { envelopeId: row.id, reservationId },
      );
    }
    if (row.costLimitMicros !== null) {
      if (nextCostReserved + nextCostSpent > row.costLimitMicros) {
        throw budgetConflict(`Actual usage exceeds the cost limit on envelope ${row.id}`, {
          envelopeId: row.id,
          reservationId,
          requested: costMicros,
        });
      }
    }
  }
  const releasedTokens = Math.max(0, heldTokens - tokens);
  const releasedCost = Math.max(0, heldCost - costMicros);
  const now = new Date();
  for (const row of chain) {
    await tx
      .update(budgetEnvelopes)
      .set({
        tokenReserved: row.tokenReserved - heldTokens,
        tokenSpent: row.tokenSpent + tokens,
        costReservedMicros: row.costReservedMicros - heldCost,
        costSpentMicros: row.costSpentMicros + costMicros,
        updatedAt: now,
      })
      .where(eq(budgetEnvelopes.id, row.id));
  }
  const [updated] = await tx
    .update(budgetReservations)
    .set({
      status: "consumed",
      tokensConsumed: tokens,
      costConsumedMicros: costMicros,
      tokensReleased: releasedTokens,
      costReleasedMicros: releasedCost,
      ...(input.provider !== undefined ? { provider: input.provider } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.ref !== undefined ? { ref: input.ref } : {}),
      updatedAt: now,
    })
    .where(eq(budgetReservations.id, reservationId))
    .returning();
  if (!updated) {
    throw runTreeError("BUDGET_RESERVATION_UPDATE_FAILED", "Reservation update failed", 500);
  }
  const ledgerRows = chain.flatMap((row) => [
    {
      orgId: input.orgId,
      envelopeId: row.id,
      runId: reservation.runId,
      reservationId,
      kind: "consume" as const,
      tokens,
      costMicros,
      provider: input.provider ?? reservation.provider,
      model: input.model ?? reservation.model,
      ref: input.ref ?? reservation.ref,
    },
    ...(releasedTokens > 0 || releasedCost > 0
      ? [
          {
            orgId: input.orgId,
            envelopeId: row.id,
            runId: reservation.runId,
            reservationId,
            kind: "release" as const,
            tokens: releasedTokens,
            costMicros: releasedCost,
            provider: input.provider ?? reservation.provider,
            model: input.model ?? reservation.model,
            ref: input.ref ?? reservation.ref,
          },
        ]
      : []),
  ]);
  await tx.insert(budgetLedger).values(ledgerRows);
  return { reservation: updated, replayed: false };
}

export async function consumeBudget(
  db: Database,
  input: ConsumeBudgetInput,
): Promise<BudgetReservationResult> {
  return db.transaction((tx) => consumeBudgetTx(tx, input));
}

export async function releaseBudgetTx(
  tx: RunTx,
  input: ReleaseBudgetInput,
): Promise<BudgetReservationResult> {
  const reservationId = assertUuid(input.reservationId, "reservationId");
  const initial = await loadReservation(tx, input.orgId, reservationId);
  if (!initial) {
    throw runTreeError("BUDGET_RESERVATION_NOT_FOUND", "Budget reservation not found", 404, {
      reservationId,
    });
  }
  const envelope = await loadEnvelopeById(tx, input.orgId, initial.envelopeId);
  if (!envelope) {
    throw runTreeError("BUDGET_ENVELOPE_NOT_FOUND", "Reservation's envelope not found", 404);
  }
  const chain = await lockAndLoadChain(tx, input.orgId, envelope);
  const [reservation] = await tx
    .select()
    .from(budgetReservations)
    .where(and(eq(budgetReservations.orgId, input.orgId), eq(budgetReservations.id, reservationId)))
    .for("update");
  if (!reservation) {
    throw runTreeError("BUDGET_RESERVATION_NOT_FOUND", "Budget reservation not found", 404, {
      reservationId,
    });
  }
  if (reservation.status !== "held") {
    // Consumed already released its unused part inside `consume`; released is already done.
    return { reservation, replayed: true };
  }
  const heldTokens = reservation.tokensReserved;
  const heldCost = reservation.costReservedMicros;
  const now = new Date();
  for (const row of chain) {
    const nextReserved = row.tokenReserved - heldTokens;
    const nextCostReserved = row.costReservedMicros - heldCost;
    if (nextReserved < 0 || nextCostReserved < 0) {
      throw runTreeError(
        "BUDGET_ENVELOPE_INVARIANT",
        "Envelope reserved total is below the held reservation",
        409,
        { envelopeId: row.id, reservationId },
      );
    }
    await tx
      .update(budgetEnvelopes)
      .set({
        tokenReserved: nextReserved,
        costReservedMicros: nextCostReserved,
        updatedAt: now,
      })
      .where(eq(budgetEnvelopes.id, row.id));
  }
  const [updated] = await tx
    .update(budgetReservations)
    .set({
      status: "released",
      tokensReleased: heldTokens,
      costReleasedMicros: heldCost,
      updatedAt: now,
    })
    .where(eq(budgetReservations.id, reservationId))
    .returning();
  if (!updated) {
    throw runTreeError("BUDGET_RESERVATION_UPDATE_FAILED", "Reservation update failed", 500);
  }
  await tx.insert(budgetLedger).values(
    chain.map((row) => ({
      orgId: input.orgId,
      envelopeId: row.id,
      runId: reservation.runId,
      reservationId,
      kind: "release" as const,
      tokens: heldTokens,
      costMicros: heldCost,
      provider: reservation.provider,
      model: reservation.model,
      ref: reservation.ref,
    })),
  );
  return { reservation: updated, replayed: false };
}

export async function releaseBudget(
  db: Database,
  input: ReleaseBudgetInput,
): Promise<BudgetReservationResult> {
  return db.transaction((tx) => releaseBudgetTx(tx, input));
}

export async function checkRunCapability(
  db: Database,
  input: {
    orgId: string;
    runId: string;
    capability: string;
    liveCheck?: LiveRevocationCheck;
  },
): Promise<RunCapabilityDecision> {
  const run = await getRunRef(db, input.orgId, input.runId);
  if (!run) return { allowed: false, reason: "run_not_found" };
  if (run.effectiveCaps === null) {
    return { allowed: false, reason: "authority_snapshot_missing", run };
  }
  if (!runSnapshotAllows(run, input.capability)) {
    return { allowed: false, reason: "capability_not_granted", run };
  }
  if (input.liveCheck) {
    // The hook gets an immutable attribution copy; it cannot mutate the record returned to the
    // caller, and the grant/user it sees are the ones inherited at run creation.
    const attributedRun = Object.freeze({
      ...run,
      effectiveCaps: run.effectiveCaps ? Object.freeze([...run.effectiveCaps]) : null,
    }) as unknown as RunRefRow;
    try {
      const allowed = await input.liveCheck({
        orgId: input.orgId,
        runId: input.runId,
        capability: input.capability,
        run: attributedRun,
      });
      if (!allowed) return { allowed: false, reason: "revoked", run };
    } catch (cause) {
      // A revocation lookup that fails is not permission: fail closed.
      noteSwallowed("run-tree.checkRunCapability#revocation", cause);
      return { allowed: false, reason: "revocation_check_failed", run };
    }
  }
  return { allowed: true, run };
}
