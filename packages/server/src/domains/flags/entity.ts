import { AggregateRoot } from "../../platform/aggregate-root";
import { FlagEvents } from "./events";
import {
  createFlagOffValue,
  validateFlagDefaultValue,
  validateFlagOffValue,
} from "./flag-validation";
import type { FlagDTO, FlagMutableStatus, FlagStatus, FlagType, TargetingRule } from "./ports";
import {
  assertFlagArchivable,
  assertFlagStatusUpdate,
  assertFlagUnarchivable,
} from "./shared/flag-status";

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
    requestedOffValue: unknown,
    targeting: TargetingRule[],
    schemaId: string | null,
    variantId: string | null,
  ): FeatureFlag {
    validateFlagDefaultValue(type, defaultValue);
    if (requestedOffValue !== undefined) validateFlagOffValue(type, requestedOffValue);
    const offValue = createFlagOffValue(type, defaultValue, requestedOffValue);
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
    status?: FlagMutableStatus,
    schemaId?: string | null,
    variantId?: string | null,
  ): void {
    if (description !== undefined) this.description = description;
    if (defaultValue !== undefined) {
      validateFlagDefaultValue(this.type, defaultValue);
      this.defaultValue = defaultValue;
    }
    if (offValue !== undefined) {
      validateFlagOffValue(this.type, offValue);
      this.offValue = offValue;
    }
    if (targeting !== undefined) this.targeting = targeting;
    assertFlagStatusUpdate(status);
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
    assertFlagArchivable(this.status, this.id);
    this.status = "archived";
    this.updatedAt = new Date();
    this.apply(FlagEvents.DELETED, {
      flagId: this.id,
      orgId: this.orgId,
      key: this.key,
    });
  }

  unarchive(): void {
    assertFlagUnarchivable(this.status, this.id);
    this.status = "inactive";
    this.updatedAt = new Date();
    this.apply(FlagEvents.UPDATED, {
      flagId: this.id,
      orgId: this.orgId,
      key: this.key,
    });
  }
}
