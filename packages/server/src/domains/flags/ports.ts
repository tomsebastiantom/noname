// One home for the vocabulary: the contract package, which the client parses against (CON-03).
import type {
  EvaluationRecord as ContractEvaluationRecord,
  EvaluationResult as ContractEvaluationResult,
  CursorPage,
  FlagMutableStatus,
  FlagRevisionAction,
  FlagStatus,
  FlagType,
  HistoryActor,
  HistoryChange,
  ResourceLifecycle,
  ResourceOwner,
} from "@noname/contracts";

export type {
  FlagMutableStatus,
  FlagRevisionAction,
  FlagStatus,
  FlagType,
  HistoryActor,
  HistoryChange,
  ResourceLifecycle,
  ResourceOwner,
};

/** Server-side lifecycle: dates stay Date until the route serialises the shared wire shape. */
export type FlagLifecycle = Omit<ResourceLifecycle, "usage"> & {
  usage: Omit<ResourceLifecycle["usage"], "lastUsedAt"> & { lastUsedAt: Date | null };
};

/** The kind vocabulary comes from the contract's record; adding a member there is a compile error here, not a silent drift. */
export type EvaluationSubjectKind = NonNullable<ContractEvaluationRecord["subjectKind"]>;

export type EvaluationSubject = {
  kind: EvaluationSubjectKind;
  key: string;
};

// Type-level guard: the local union must still be exactly the contract's members. Lives here (not in a test) because the server
// tsconfig excludes tests from typecheck, so only a non-test file can hold a compile-time assertion.
type AssertSameKinds =
  EvaluationSubjectKind extends NonNullable<ContractEvaluationRecord["subjectKind"]>
    ? NonNullable<ContractEvaluationRecord["subjectKind"]> extends EvaluationSubjectKind
      ? true
      : never
    : never;
const _subjectKindsMatch: AssertSameKinds = true;
void _subjectKindsMatch;

export type ContextPropertyValue = string | number | boolean;
export type ContextProperties = Record<string, ContextPropertyValue>;

export interface TargetingRule {
  priority: number;
  condition: Condition;
  value: unknown;
}

export type Condition =
  | { type: "audience"; key: string }
  | { type: "audience_group"; keys: string[] }
  | { type: "percentage"; percent: number; seed?: string }
  | {
      type: "property_match";
      property: string;
      operator: "eq" | "neq" | "in" | "gt" | "lt";
      value: ContextPropertyValue | ContextPropertyValue[];
    }
  | { type: "always" }
  | { type: "expression"; expr: string };

export interface FlagEvaluationContext {
  orgId: string;
  subject: EvaluationSubject;
  audienceKeys: string[];
  contextProperties: ContextProperties;
  schemaId: string | null;
  variantId: string | null;
}

export interface FlagDTO {
  id: string;
  orgId: string;
  key: string;
  type: FlagType;
  description: string;
  defaultValue: unknown;
  /** Served to everyone while the flag is Off; boolean/percentage flags always carry false. */
  offValue: unknown;
  targeting: TargetingRule[];
  status: FlagStatus;
  schemaId: string | null;
  variantId: string | null;
  /** Current edit revision; incremented exactly when a matching flag_revisions row is appended. */
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

export type EvaluationResult = ContractEvaluationResult;

/** The wire record with `evaluatedAt` widened to a `Date`; `subjectKind` keeps the domain's subject union. */
export type EvaluationRecord = Omit<ContractEvaluationRecord, "subjectKind" | "evaluatedAt"> & {
  /** Null only for pre-subject legacy history whose subject could not be recovered. */
  subjectKind: EvaluationSubjectKind | null;
  flagRevision: number | null;
  evaluatedAt: Date;
};

export interface CreateFlagInput {
  key: string;
  type: FlagType;
  description?: string;
  defaultValue: unknown;
  offValue?: unknown;
  targeting?: TargetingRule[];
  schemaId?: string | null;
  variantId?: string | null;
}

/** Storage create input: the aggregate has already resolved the off value, so it is always present. */
export interface ResolvedCreateFlagInput extends Omit<CreateFlagInput, "offValue"> {
  offValue: unknown;
}

export interface UpdateFlagInput {
  description?: string;
  defaultValue?: unknown;
  offValue?: unknown;
  targeting?: TargetingRule[];
  status?: FlagMutableStatus;
  schemaId?: string | null;
  variantId?: string | null;
}

export interface FlagStorage {
  create(orgId: string, input: ResolvedCreateFlagInput, actor?: HistoryActor): Promise<FlagDTO>;
  findById(orgId: string, id: string): Promise<FlagDTO | null>;
  findByKey(orgId: string, key: string): Promise<FlagDTO | null>;
  /** Keyset page over flags ordered by `key ASC, id ASC`; returns at most `limit + 1` rows. */
  listPage(orgId: string, filters: FlagFilters, page: FlagListPage): Promise<FlagDTO[]>;
  /** Exact count for the same tenant and filters as `listPage`. */
  count(orgId: string, filters: FlagFilters): Promise<number>;
  /** Every serving (non-archived) flag for one tenant, ordered by key/id: the evaluation-all cache source. */
  listServing(orgId: string): Promise<FlagDTO[]>;
  /** Serving flags for exactly the requested keys, in one org-scoped query. */
  listServingByKeys(orgId: string, keys: readonly string[]): Promise<FlagDTO[]>;
  update(orgId: string, id: string, input: UpdateFlagInput, actor?: HistoryActor): Promise<FlagDTO>;
  archive(orgId: string, id: string, actor?: HistoryActor): Promise<FlagDTO>;
  unarchive(orgId: string, id: string, actor?: HistoryActor): Promise<FlagDTO>;
  changeOwner(
    orgId: string,
    id: string,
    owner: ResourceOwner | null,
    actor?: HistoryActor,
  ): Promise<void>;
  listRevisionsPage(
    orgId: string,
    flagId: string,
    filters: FlagRevisionFilters,
    page: FlagRevisionPage,
  ): Promise<FlagRevisionRecord[]>;
  getLifecycle(orgId: string, flagId: string, now: Date): Promise<FlagLifecycle | null>;
  recordEvaluation(record: Omit<EvaluationRecord, "id">): Promise<void>;
  /** Bulk insert — used on the per-request evaluate() path so N flags cost one round-trip, not N. */
  recordEvaluations(records: Omit<EvaluationRecord, "id">[]): Promise<void>;
  listEvaluations(flagId: string, filters?: EvaluationFilters): Promise<EvaluationRecord[]>;
  /**
   * Keyset page over evaluation history ordered by `evaluatedAt DESC, id DESC`, returning at
   * most `limit + 1` rows. `cursorEvaluatedAt` is the exact microsecond literal used by the keyset.
   */
  listEvaluationsPage(
    flagId: string,
    filters: EvaluationFilters,
    page: FlagEvaluationPage,
  ): Promise<EvaluationPageRow[]>;
  /**
   * Retention sweep: delete evaluations recorded before `cutoff` and return how many went.
   *
   * `flag_evaluations` has no natural expiry — it is written on every flag evaluation, which is a
   * per-request path — so without this the table grows without bound (S12).
   */
  deleteEvaluationsOlderThan(cutoff: Date): Promise<number>;
}

/** `serving` is the internal read filter for every non-archived flag; wire status filters stay FlagStatus. */
export type FlagFilterStatus = FlagStatus | "serving";

export interface FlagFilters {
  status?: FlagFilterStatus;
  schemaId?: string | null;
  type?: FlagType;
  /** Trimmed, non-empty case-insensitive search over key and description. */
  q?: string;
}

export interface EvaluationFilters {
  from?: Date;
  to?: Date;
  subjectKind?: EvaluationSubject["kind"];
}

export interface FlagRevisionFilters {
  from?: Date;
  to?: Date;
  actor?: string;
  action?: FlagRevisionAction;
  changedField?: string;
}

export type FlagRevisionRecord = {
  id: string;
  orgId: string;
  flagId: string;
  revision: number;
  action: FlagRevisionAction;
  actor: HistoryActor;
  changes: HistoryChange[];
  snapshot: Record<string, unknown>;
  createdAt: Date;
};

export type FlagRevisionCursorPosition = readonly [revision: number, id: string];

export interface FlagRevisionPage {
  limit: number;
  position: FlagRevisionCursorPosition | null;
}

export type FlagPreviewResult = {
  result: EvaluationResult;
  evaluatedRevision: number;
  status: FlagStatus;
  wouldServe: boolean;
};

export interface FlagService {
  create(orgId: string, input: CreateFlagInput, actor?: HistoryActor): Promise<FlagDTO>;
  listPage(
    orgId: string,
    filters: FlagFilters,
    page: FlagListPage,
    cursor?: { kind: string; fingerprint: string },
  ): Promise<CursorPage<FlagDTO>>;
  count(orgId: string, filters: FlagFilters): Promise<number>;
  get(orgId: string, id: string): Promise<FlagDTO | null>;
  update(orgId: string, id: string, input: UpdateFlagInput, actor?: HistoryActor): Promise<FlagDTO>;
  archive(orgId: string, id: string, actor?: HistoryActor): Promise<FlagDTO>;
  unarchive(orgId: string, id: string, actor?: HistoryActor): Promise<FlagDTO>;
  changeOwner(
    orgId: string,
    id: string,
    owner: ResourceOwner | null,
    actor?: HistoryActor,
  ): Promise<FlagLifecycle>;
  evaluate(
    orgId: string,
    context: Partial<FlagEvaluationContext>,
    flagKeys?: string[],
  ): Promise<EvaluationResult[]>;
  evaluateBatch(
    orgId: string,
    contexts: Partial<FlagEvaluationContext>[],
    flagKeys?: string[],
  ): Promise<{ subjectKind: EvaluationSubject["kind"]; evaluations: EvaluationResult[] }[]>;
  listEvaluations(
    orgId: string,
    flagId: string,
    filters?: EvaluationFilters,
  ): Promise<EvaluationRecord[]>;
  listEvaluationsPage(
    orgId: string,
    flagId: string,
    filters: EvaluationFilters,
    page: FlagEvaluationPage,
  ): Promise<CursorPage<EvaluationRecord>>;
  listRevisionsPage(
    orgId: string,
    flagId: string,
    filters: FlagRevisionFilters,
    page: FlagRevisionPage,
  ): Promise<CursorPage<FlagRevisionRecord>>;
  getLifecycle(orgId: string, flagId: string): Promise<FlagLifecycle>;
  preview(
    orgId: string,
    flagId: string,
    context: Partial<FlagEvaluationContext>,
  ): Promise<FlagPreviewResult>;
}

/** `[flag.key, flag.id]` — the exact ordered position of a flag list page. */
export type FlagCursorPosition = readonly [key: string, id: string];

/** `[exact microsecond evaluated_at literal, evaluation.id]` for the newest-first history. */
export type EvaluationCursorPosition = readonly [evaluatedAt: string, id: string];

export interface FlagListPage {
  limit: number;
  position: FlagCursorPosition | null;
}

export interface FlagEvaluationPage {
  limit: number;
  position: EvaluationCursorPosition | null;
}

/** An evaluation row plus the store-formatted cursor key (removed before the DTO leaves the service). */
export type EvaluationPageRow = EvaluationRecord & { cursorEvaluatedAt?: string };
