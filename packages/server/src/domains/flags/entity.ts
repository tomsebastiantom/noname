import { AggregateRoot } from "../../platform/aggregate-root";
import { FlagEvents } from "./events";
import type { FlagDTO, FlagStatus, FlagType, TargetingRule } from "./ports";

export class FeatureFlag extends AggregateRoot {
  constructor(
    public readonly id: string,
    public readonly orgId: string,
    public key: string,
    public type: FlagType,
    public description: string,
    public defaultValue: unknown,
    public offValue: unknown,
    public targeting: TargetingRule[],
    public status: FlagStatus,
    public schemaId: string | null,
    public variantId: string | null,
    public readonly createdAt: Date,
    public updatedAt: Date,
  ) {
    super();
  }

  static create(
    orgId: string,
    key: string,
    type: FlagType,
    description: string,
    defaultValue: unknown,
    offValue: unknown,
    targeting: TargetingRule[],
    schemaId: string | null,
    variantId: string | null,
  ): FeatureFlag {
    const flag = new FeatureFlag(
      crypto.randomUUID(),
      orgId,
      key,
      type,
      description,
      defaultValue,
      offValue,
      targeting,
      "active",
      schemaId,
      variantId,
      new Date(),
      new Date(),
    );
    flag.apply(FlagEvents.CREATED, {
      flagId: flag.id,
      orgId,
      key,
      type,
    });
    return flag;
  }

  static fromDTO(dto: FlagDTO): FeatureFlag {
    return new FeatureFlag(
      dto.id,
      dto.orgId,
      dto.key,
      dto.type,
      dto.description,
      dto.defaultValue,
      dto.offValue,
      dto.targeting,
      dto.status,
      dto.schemaId,
      dto.variantId,
      dto.createdAt,
      dto.updatedAt,
    );
  }

  update(
    description?: string,
    defaultValue?: unknown,
    offValue?: unknown,
    targeting?: TargetingRule[],
    status?: FlagStatus,
    schemaId?: string | null,
    variantId?: string | null,
  ): void {
    if (description !== undefined) this.description = description;
    if (defaultValue !== undefined) this.defaultValue = defaultValue;
    if (offValue !== undefined) this.offValue = offValue;
    if (targeting !== undefined) this.targeting = targeting;
    if (status !== undefined) this.status = status;
    if (schemaId !== undefined) this.schemaId = schemaId;
    if (variantId !== undefined) this.variantId = variantId;
    this.updatedAt = new Date();
    this.apply(FlagEvents.UPDATED, {
      flagId: this.id,
      orgId: this.orgId,
      key: this.key,
    });
  }

  archive(): void {
    this.status = "archived";
    this.updatedAt = new Date();
    this.apply(FlagEvents.DELETED, {
      flagId: this.id,
      orgId: this.orgId,
      key: this.key,
    });
  }

  unarchive(): void {
    this.status = "inactive";
    this.updatedAt = new Date();
    this.apply(FlagEvents.UPDATED, {
      flagId: this.id,
      orgId: this.orgId,
      key: this.key,
    });
  }
}
