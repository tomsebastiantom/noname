/**
 * The adapter's view of an instance: every field the database row guarantees.
 *
 * The commerce vertical consumes a narrower contract (`@noname/verticals/commerce/aggregate-contract`) because it must
 * not depend on the server. `contract-compat.ts` asserts the two stay assignable, which is what stops the copies
 * from diverging again (VER-06).
 */
export interface AggregateInstanceDTO {
  id: string;
  orgId: string;
  aggregateType: string;
  currentState: string;
  context: Record<string, unknown>;
  /** Monotonic optimistic-concurrency revision; absent only in legacy test adapters. */
  revision?: number;
  /** Definition version this instance started on; absent only in legacy test adapters. */
  typeVersion?: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface AggregateInstanceSearch {
  aggregateType?: string;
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
  cursor?: string;
  limit?: number;
}

export interface AggregateInstancePage {
  items: AggregateInstanceDTO[];
  nextCursor: string | null;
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

export interface AggregateStorage {
  /** Current definition when `version` is omitted; the pinned version otherwise. */
  findDefinition(
    orgId: string,
    name: string,
    version?: number,
  ): Promise<AggregateTypeDefinition | null>;
  saveDefinition(
    orgId: string,
    definition: AggregateTypeDefinition,
  ): Promise<AggregateTypeDefinition>;
  listDefinitions(orgId: string): Promise<AggregateTypeDefinition[]>;

  createInstance(
    orgId: string,
    aggregateType: string,
    initialState: string,
    context: Record<string, unknown>,
    typeVersion: number,
  ): Promise<AggregateInstanceDTO>;
  findInstance(orgId: string, id: string): Promise<AggregateInstanceDTO | null>;
  /** Atomically compare-and-swap the state and append its successful transition record. */
  commitTransition(
    instance: AggregateInstanceDTO,
    expectedRevision: number,
    event: string,
    result: TransitionResult,
    params: Record<string, unknown>,
  ): Promise<AggregateInstanceDTO>;
  listInstances(orgId: string): Promise<AggregateInstanceDTO[]>;
  searchInstances?(orgId: string, query: AggregateInstanceSearch): Promise<AggregateInstancePage>;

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
  instance: AggregateInstanceDTO;
  params: Record<string, unknown>;
  definition: AggregateTypeDefinition;
}

export type Guard = (ctx: GuardContext) => Promise<GuardResult> | GuardResult;

export interface AggregateRuntime {
  load(orgId: string, name: string): Promise<AggregateTypeDefinition>;
  define(orgId: string, definition: AggregateTypeDefinition): Promise<AggregateTypeDefinition>;
  listDefinitions(orgId: string): Promise<AggregateTypeDefinition[]>;
  start(
    orgId: string,
    aggregateType: string,
    context: Record<string, unknown>,
  ): Promise<AggregateInstanceDTO>;
  transition(
    orgId: string,
    instanceId: string,
    event: string,
    params?: Record<string, unknown>,
    expectedRevision?: number,
  ): Promise<AggregateInstanceDTO>;
  listInstances(orgId: string): Promise<AggregateInstanceDTO[]>;
  searchInstances(orgId: string, query: AggregateInstanceSearch): Promise<AggregateInstancePage>;
  getInstance(orgId: string, id: string): Promise<AggregateInstanceDTO | null>;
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
  AggregateStateDefinition,
  AggregateTransitionDefinition,
  AggregateTypeDefinition,
  GuardDefinition,
} from "@noname/contracts";

// These four shapes are declared once, in @noname/contracts (VER-05): the verticals own the JSON that the engine loads, so a second declaration here was a mirror kept honest
// only by an assignability test. Re-exported so this module's public surface is unchanged.
export type {
  AggregateStateDefinition,
  AggregateTransitionDefinition,
  AggregateTypeDefinition,
  GuardDefinition,
};
