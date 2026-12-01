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

/** The summary projection: what create and status changes return, with no version history. */
export type AudienceDefinitionSummary = Omit<
  ContractAudienceDefinitionSummary,
  "createdAt" | "updatedAt"
> & { createdAt: Date; updatedAt: Date };

/** Persistence operations for authoring and activating tenant rule versions. */
export interface AudienceRuleStorage {
  createDefinition(orgId: string, key: string, actorId: string): Promise<AudienceDefinitionSummary>;
  getDefinition(orgId: string, key: string): Promise<AudienceDefinition | null>;
  listDefinitions(orgId: string): Promise<AudienceDefinition[]>;
  createVersion(input: AudienceDefinitionVersion): Promise<AudienceDefinitionVersion>;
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
  listDefinitions(orgId: string): Promise<AudienceDefinition[]>;
  getDefinition(orgId: string, key: string): Promise<AudienceDefinition | null>;
  createVersion(
    orgId: string,
    key: string,
    input: Omit<
      AudienceDefinitionVersion,
      "orgId" | "audienceKey" | "version" | "status" | "createdAt" | "activatedAt"
    >,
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
