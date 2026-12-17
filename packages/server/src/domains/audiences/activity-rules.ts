import type { CursorPage } from "@noname/contracts";
import type {
  AudienceCondition,
  AudienceExpiry,
  AudienceFieldType,
  AudienceOperator,
  AudienceDefinition as ContractAudienceDefinition,
  AudienceDefinitionSummary as ContractAudienceDefinitionSummary,
  AudienceDefinitionVersion as ContractAudienceDefinitionVersion,
  RegisteredActivityType as ContractRegisteredActivityType,
  RegisteredActivityField,
} from "@noname/contracts";
import type { AudienceDefinitionPage, AudienceVersionPage } from "./pagination";

// The wire vocabulary is the domain vocabulary (CON-03 §5.1). Derived aliases, not copies: a field added to the contract is visible
// here immediately, and the divergence that remains is only the projection this server performs.
export type {
  AudienceCondition,
  AudienceExpiry,
  AudienceFieldType,
  AudienceOperator,
  RegisteredActivityField,
};
export type AudienceScalar = string | number | boolean;

/** The registry's definition adds the validator the wire shape cannot carry. */
export type RegisteredActivityType = ContractRegisteredActivityType & {
  validateFacts(facts: unknown): facts is Record<string, unknown>;
};

/** A trusted, versioned fact envelope emitted by a server-owned domain. */
export interface DomainActivity {
  orgId: string;
  activityId: string;
  type: string;
  version: number;
  subjectUserId?: string | null;
  occurredAt: Date;
  facts: Record<string, unknown>;
}

/** Registry used to validate producer-owned activity schemas and expose safe rule fields. */
export interface ActivityTypeRegistry {
  register(definition: RegisteredActivityType): void;
  get(type: string, version: number): RegisteredActivityType | undefined;
  list(): Array<Omit<RegisteredActivityType, "validateFacts">>;
  validate(activity: DomainActivity): void;
}

/** The wire version with its timestamps widened to `Date` — the only projection this server performs. */
export type AudienceDefinitionVersion = Omit<
  ContractAudienceDefinitionVersion,
  "createdAt" | "activatedAt"
> & { createdAt: Date; activatedAt?: Date | null };

/** The wire definition with its timestamps widened to `Date`. */
export type AudienceDefinition = Omit<
  ContractAudienceDefinition,
  "createdAt" | "updatedAt" | "versions"
> & {
  createdAt: Date;
  updatedAt: Date;
  versions: AudienceDefinitionVersion[];
};

/**
 * What a caller supplies to author a draft version: the writer owns the rule and the actor; the service owns the key,
 * the ordering (`version`), the status and the timestamps.
 *
 * `createdBy` is **required** — `audience_type_versions.created_by` is NOT NULL, and leaving it to the caller's memory
 * is exactly how an agent apply wrote a version with no actor (DEF-WF-1). It is part of the input type so the compiler
 * asks for it instead of the database refusing it.
 */
export type AudienceDefinitionVersionInput = Omit<
  AudienceDefinitionVersion,
  "orgId" | "audienceKey" | "version" | "status" | "createdAt" | "activatedAt"
>;

/** The summary projection: what create and status changes return, with no version history. */
export type AudienceDefinitionSummary = Omit<
  ContractAudienceDefinitionSummary,
  "createdAt" | "updatedAt"
> & { createdAt: Date; updatedAt: Date };

/** Persistence operations for authoring and activating tenant rule versions. */
export interface AudienceRuleStorage {
  createDefinition(orgId: string, key: string, actorId: string): Promise<AudienceDefinitionSummary>;
  getDefinition(orgId: string, key: string): Promise<AudienceDefinition | null>;
  /** Keyset page (`key ASC, id ASC`) of definition summaries, at most `limit + 1` rows. */
  listDefinitions(orgId: string, page: AudienceDefinitionPage): Promise<AudienceDefinitionSummary[]>;
  /** Keyset page (`version ASC`) of one definition's versions, at most `limit + 1` rows. */
  listVersions(
    orgId: string,
    audienceKey: string,
    page: AudienceVersionPage,
  ): Promise<AudienceDefinitionVersion[]>;
  createVersion(input: AudienceDefinitionVersion): Promise<AudienceDefinitionVersion>;
  /**
   * Create a version and, when the definition does not exist yet, the definition too — **one transaction**.
   *
   * A version has no home without its definition, so a writer that creates both (the agent apply path) must not be
   * able to leave a definition with no version behind (DEF-WF-1 wrote an orphan `repeat-buyers-60d`). The number is
   * assigned inside the transaction: the next version is a property of the rows being written, not of a read that can
   * race the insert.
   */
  createVersionEnsuringDefinition(
    input: Omit<AudienceDefinitionVersion, "version">,
  ): Promise<AudienceDefinitionVersion>;
  activateVersion(
    orgId: string,
    key: string,
    version: number,
    at: Date,
    actorId?: string,
  ): Promise<AudienceDefinitionVersion>;
  setStatus(
    orgId: string,
    key: string,
    status: "disabled" | "archived",
    actorId: string,
  ): Promise<AudienceDefinitionSummary | null>;
  activeVersions(orgId: string): Promise<AudienceDefinitionVersion[]>;
}

/** Tenant rule-authoring API; activity processing and rendering are separate capabilities. */
export interface AudienceRuleService {
  readonly activityTypes: ActivityTypeRegistry;
  createDefinition(orgId: string, key: string, actorId: string): Promise<AudienceDefinitionSummary>;
  listDefinitions(
    orgId: string,
    page: AudienceDefinitionPage,
  ): Promise<CursorPage<AudienceDefinitionSummary>>;
  listVersions(
    orgId: string,
    key: string,
    page: AudienceVersionPage,
  ): Promise<CursorPage<AudienceDefinitionVersion>>;
  getDefinition(orgId: string, key: string): Promise<AudienceDefinition | null>;
  createVersion(
    orgId: string,
    key: string,
    input: AudienceDefinitionVersionInput,
  ): Promise<AudienceDefinitionVersion>;
  /**
   * The atomic authoring path for a writer that owns the definition and its first version as one unit (the agent
   * apply path): the definition is created when missing, the version is numbered, and both commit together.
   *
   * The human routes keep their two explicit steps (`POST /definitions`, then `POST /definitions/:key/versions`), so
   * "the definition already exists" stays a decision a person made; this method only removes the orphan window for a
   * caller that must not be able to leave one.
   */
  createVersionEnsuringDefinition(
    orgId: string,
    key: string,
    input: AudienceDefinitionVersionInput,
  ): Promise<AudienceDefinitionVersion>;
  validateVersion(
    orgId: string,
    key: string,
    version: number,
    sample?: DomainActivity,
  ): Promise<{ valid: boolean; matches?: boolean }>;
  activateVersion(
    orgId: string,
    key: string,
    version: number,
    actorId?: string,
  ): Promise<AudienceDefinitionVersion>;
  setStatus(
    orgId: string,
    key: string,
    status: "disabled" | "archived",
    actorId: string,
  ): Promise<AudienceDefinitionSummary | null>;
}
