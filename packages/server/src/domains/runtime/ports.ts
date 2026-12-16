/**
 * The adapter's view of an instance: every field the database row guarantees.
 *
 * The commerce vertical consumes a narrower contract (`@noname/verticals/commerce/aggregate-contract`) because it must
 * not depend on the server. `contract-compat.ts` asserts the two stay assignable, which is what stops the copies
 * from diverging again (VER-06).
 */
export interface StateMachineInstanceDTO {
  id: string;
  orgId: string;
  stateMachine: string;
  currentState: string;
  context: Record<string, unknown>;
  /** Monotonic optimistic-concurrency revision; absent only in legacy test adapters. */
  revision?: number;
  /** Definition version this instance started on; absent only in legacy test adapters. */
  typeVersion?: number;
  createdAt: Date;
  updatedAt: Date;
}

/** The filters/sort inputs of an instance search; `cursor`/`limit` are page transport, not filters. */
export interface StateMachineInstanceSearchFilter {
  stateMachine?: string;
  states?: string[];
  contextEquals?: Record<string, string | number | boolean>;
  contextAnyOf?: Record<string, Array<string | number | boolean>>;
  contextExists?: string[];
  search?: string;
  searchContextFields?: string[];
  createdAfter?: Date;
  createdBefore?: Date;
  contextDateField?: string;
  contextDateAfter?: Date;
  contextDateBefore?: Date;
}

export interface StateMachineInstanceSearch extends StateMachineInstanceSearchFilter {
  cursor?: string;
  limit?: number;
}

export interface StateMachineInstancePage {
  items: StateMachineInstanceDTO[];
  nextCursor: string | null;
}

/**
 * A self-contained position in the instance list/search order: the exact sort date in UTC
 * microseconds plus the row id. The order is `sortDate DESC, id DESC`, so both compare descending
 * as a row value. Never an id-only pointer that a later query re-reads.
 */
export type StateMachineInstanceCursorPosition = readonly [sortAtMicros: string, id: string];

export interface StateMachineInstancePageRequest {
  /** The effective page size after endpoint capping. */
  limit: number;
  /** Decoded keyset position; raw ciphertext never reaches a store. */
  position: StateMachineInstanceCursorPosition | null;
}

/** The row filters that keep another user's cart out of an instance list. */
export interface StateMachineInstanceListScope {
  /** When set, instances of this state machine are visible only through the cart visibility rule. */
  cartStateMachine?: string | null;
  /** The authenticated viewer, or null for an unauthenticated caller. */
  viewerUserId?: string | null;
}

/** A store row for the instance list/search: the DTO plus the exact sort value to encode. */
export interface StateMachineInstanceCursorRow extends StateMachineInstanceDTO {
  cursorSortAt: string;
}

/** A self-contained position in the definition list order `name ASC, version ASC`. */
export type StateMachineDefinitionCursorPosition = readonly [name: string, version: number];

export interface StateMachineDefinitionPageRequest {
  limit: number;
  position: StateMachineDefinitionCursorPosition | null;
}

export interface TransitionResult {
  success: boolean;
  fromState: string;
  toState: string;
  guardResult?: GuardResult;
  error?: string;
}

export interface GuardResult {
  passed: boolean;
  name: string;
  reason?: string;
}

/**
 * A state machine version row, as the **publish** action reads and writes it (RFC-WORKFLOW-008 D1).
 *
 * `definition` is the immutable compiled input; `status`/`createdBy`/`publishedAt` are the lifecycle a publish moves.
 * The port is separate from `StateMachineStorage` on purpose: the engine compiles and runs instances from definitions and
 * never needs the lifecycle, so a test double that only serves transitions must not have to model publish bookkeeping.
 */
export interface StateMachineVersionRecord {
  orgId: string;
  name: string;
  version: number;
  definition: StateMachineDefinition;
  status: "draft" | "published";
  /** The actor that published this version, or `null` while draft. */
  createdBy: string | null;
  publishedAt: Date | null;
}

/**
 * The lifecycle side of `state_machine_versions`: what publish reads before compiling and writes after.
 *
 * `findVersion` answers **exactly** the row asked for (the head version when `version` is omitted) and `null` when it
 * does not exist — never the `state_machines` fallback `StateMachineStorage.findDefinition` keeps for legacy instances.
 * A publish compiles a named version, so "the head definition row" is not an answer it can use.
 */
export interface StateMachineVersionLifecycle {
  findVersion(
    orgId: string,
    name: string,
    version?: number,
  ): Promise<StateMachineVersionRecord | null>;
  /** Record the publish on an existing row. Only the lifecycle columns move; the definition is never touched. */
  markVersionPublished(
    orgId: string,
    name: string,
    version: number,
    actorId: string,
    at: Date,
  ): Promise<StateMachineVersionRecord>;
}

export interface StateMachineStorage {
  /** Current definition when `version` is omitted; the pinned version otherwise. */
  findDefinition(
    orgId: string,
    name: string,
    version?: number,
  ): Promise<StateMachineDefinition | null>;
  saveDefinition(
    orgId: string,
    definition: StateMachineDefinition,
  ): Promise<StateMachineDefinition>;
  /**
   * Definitions ordered `name ASC, version ASC`, keyset restricted and limited to `limit + 1`
   * rows so the service can build a factual continuation.
   */
  listDefinitions(
    orgId: string,
    page: StateMachineDefinitionPageRequest,
  ): Promise<StateMachineDefinition[]>;

  createInstance(
    orgId: string,
    stateMachine: string,
    initialState: string,
    context: Record<string, unknown>,
    typeVersion: number,
  ): Promise<StateMachineInstanceDTO>;
  findInstance(orgId: string, id: string): Promise<StateMachineInstanceDTO | null>;
  /** Atomically compare-and-swap the state and append its successful transition record. */
  commitTransition(
    instance: StateMachineInstanceDTO,
    expectedRevision: number,
    event: string,
    result: TransitionResult,
    params: Record<string, unknown>,
  ): Promise<StateMachineInstanceDTO>;
  /**
   * Instances ordered `createdAt DESC, id DESC`, filtered by org and cart visibility in the store.
   * Returns at most `limit + 1` rows with the exact sort value attached.
   */
  listInstancePage(
    orgId: string,
    scope: StateMachineInstanceListScope,
    page: StateMachineInstancePageRequest,
  ): Promise<StateMachineInstanceCursorRow[]>;
  /**
   * Filtered search ordered by the selected context date (or `createdAt`) DESC, id DESC. The
   * store applies filters + keyset and returns at most `limit + 1` rows.
   */
  searchInstances(
    orgId: string,
    query: StateMachineInstanceSearchFilter,
    page: StateMachineInstancePageRequest,
  ): Promise<StateMachineInstanceCursorRow[]>;

  logTransition(
    instanceId: string,
    event: string,
    result: TransitionResult,
    params: Record<string, unknown>,
  ): Promise<void>;
  listTransitions(instanceId: string): Promise<TransitionRecord[]>;

  /**
   * Delivery bookkeeping for the transition log, so a committed transition whose publish was lost can
   * be re-published from the log itself. `revision` is unique per instance, making
   * `(instanceId, revision)` a natural key.
   */
  markTransitionPublished(instanceId: string, revision: number): Promise<void>;

  /** Transitions committed before `olderThan` that have not been published yet, oldest first. */
  listUnpublishedTransitions(limit: number, olderThan: Date): Promise<PendingTransition[]>;
}

/** A committed transition awaiting (re)publication. Mirrors the event payload published live. */
export interface PendingTransition {
  id: string;
  instanceId: string;
  orgId: string | null;
  revision: number | null;
  event: string;
  fromState: string;
  toState: string;
  params: Record<string, unknown>;
}

export interface TransitionRecord {
  id: string;
  instanceId: string;
  event: string;
  fromState: string;
  toState: string;
  params: Record<string, unknown>;
  guardResult: Record<string, unknown>;
  success: boolean;
  error?: string;
  createdAt: Date;
}

export interface GuardContext {
  instance: StateMachineInstanceDTO;
  params: Record<string, unknown>;
  definition: StateMachineDefinition;
}

export type Guard = (ctx: GuardContext) => Promise<GuardResult> | GuardResult;

export interface StateMachineRuntime {
  load(orgId: string, name: string): Promise<StateMachineDefinition>;
  define(orgId: string, definition: StateMachineDefinition): Promise<StateMachineDefinition>;
  listDefinitions(
    orgId: string,
    page: StateMachineDefinitionPageRequest,
  ): Promise<CursorPage<StateMachineDefinition>>;
  start(
    orgId: string,
    stateMachine: string,
    context: Record<string, unknown>,
  ): Promise<StateMachineInstanceDTO>;
  transition(
    orgId: string,
    instanceId: string,
    event: string,
    params?: Record<string, unknown>,
    expectedRevision?: number,
  ): Promise<StateMachineInstanceDTO>;
  listInstances(
    orgId: string,
    scope: StateMachineInstanceListScope,
    page: StateMachineInstancePageRequest,
  ): Promise<CursorPage<StateMachineInstanceDTO>>;
  searchInstances(
    orgId: string,
    query: StateMachineInstanceSearch,
  ): Promise<StateMachineInstancePage>;
  getInstance(orgId: string, id: string): Promise<StateMachineInstanceDTO | null>;
  /** Replay the awaited post-persistence hook only for a matching successful stored transition. */
  replayPersistedTransition?(
    orgId: string,
    instanceId: string,
    event: string,
    expectedParams: Record<string, unknown>,
    expectedFinalState: string,
    expectedFromState?: string,
  ): Promise<boolean>;
}

import type {
  CursorPage,
  GuardDefinition,
  StateMachineDefinition,
  StateMachineStateDefinition,
  StateMachineTransitionDefinition,
} from "@noname/contracts";

// These four shapes are declared once, in @noname/contracts (VER-05): the verticals own the JSON that the engine loads, so a second declaration here was a mirror kept honest
// only by an assignability test. Re-exported so this module's public surface is unchanged.
export type {
  GuardDefinition,
  StateMachineDefinition,
  StateMachineStateDefinition,
  StateMachineTransitionDefinition,
};
