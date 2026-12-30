import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConflictError, ValidationError } from "../../kernel/errors/domain-error";
import { eventBus } from "../../kernel/runtime/event-bus";
import { createInMemoryFlagStorage } from "./adapters/mock";
import { FeatureFlag } from "./entity";
import { evaluateFlag, normalizeEvaluationContext, resetEvaluationThrottle } from "./evaluation";
import type { FlagDTO } from "./ports";
import { createFlagService } from "./service";

const ALICE = { type: "human" as const, id: "alice" };
const VARIANT_A = "00000000-0000-4000-8000-00000000000a";
const VARIANT_B = "00000000-0000-4000-8000-00000000000b";

function ctx(overrides: Partial<Parameters<typeof normalizeEvaluationContext>[1]> = {}) {
  return normalizeEvaluationContext("org-1", {
    subject: { kind: "account", key: "user-1" },
    ...overrides,
  });
}

function evaluate(
  flag: FlagDTO,
  overrides: Partial<Parameters<typeof normalizeEvaluationContext>[1]> = {},
) {
  return evaluateFlag(flag, ctx(overrides));
}

describe("serving switch: Off serves the off value to everyone", () => {
  beforeEach(() => {
    resetEvaluationThrottle();
  });

  it("returns offValue and ignores targeting and scope while Off, then restores targeting when On", async () => {
    const storage = createInMemoryFlagStorage();
    const service = createFlagService(storage);
    const publish = vi.spyOn(eventBus, "publish").mockResolvedValue(undefined);

    const created = await service.create(
      "org-1",
      {
        key: "new_checkout",
        type: "boolean",
        defaultValue: true,
        targeting: [
          { priority: 0, condition: { type: "audience", key: "beta_testers" }, value: false },
        ],
        variantId: VARIANT_A,
      },
      ALICE,
    );
    expect(created.offValue).toBe(false);

    const onBeta = evaluate(created, {
      audienceKeys: ["beta_testers"],
      variantId: VARIANT_A,
    });
    expect(onBeta).toMatchObject({ value: false, reason: "targeting_rule_0", matchedRule: 0 });

    const off = await service.update("org-1", created.id, { status: "inactive" }, ALICE);
    expect(off.offValue).toBe(false);
    expect(off.targeting).toEqual(created.targeting);
    expect(off.defaultValue).toBe(true);
    // Off short-circuits before targeting and before scope: beta tester and mismatched layout both get false.
    expect(evaluate(off, { audienceKeys: ["beta_testers"], variantId: VARIANT_A })).toMatchObject({
      value: false,
      matchedRule: null,
      reason: "flag_off",
    });
    expect(evaluate(off, { variantId: VARIANT_B })).toMatchObject({
      value: false,
      matchedRule: null,
      reason: "flag_off",
    });

    const evaluations = await service.evaluate("org-1", {}, ["new_checkout"]);
    expect(evaluations).toHaveLength(1);
    expect(evaluations[0]).toMatchObject({
      flagKey: "new_checkout",
      value: false,
      reason: "flag_off",
    });

    const on = await service.update("org-1", created.id, { status: "active" }, ALICE);
    expect(evaluate(on, { audienceKeys: ["beta_testers"], variantId: VARIANT_A })).toMatchObject({
      value: false,
      reason: "targeting_rule_0",
    });
    expect(evaluate(on, { variantId: VARIANT_A })).toMatchObject({
      value: true,
      reason: "default_value",
    });
    expect(evaluate(on, { variantId: VARIANT_B })).toMatchObject({
      reason: "scope_mismatch",
    });
    publish.mockRestore();
  });

  it("excludes archived flags from the roster and previews them as not serving", async () => {
    const storage = createInMemoryFlagStorage();
    const service = createFlagService(storage);
    const publish = vi.spyOn(eventBus, "publish").mockResolvedValue(undefined);

    const created = await service.create(
      "org-1",
      { key: "retired", type: "boolean", defaultValue: true },
      ALICE,
    );
    await service.update("org-1", created.id, { status: "inactive" }, ALICE);
    const archived = await service.archive("org-1", created.id, ALICE);

    expect(await storage.listServing("org-1")).toEqual([]);
    expect(await storage.listServingByKeys("org-1", ["retired"])).toEqual([]);
    expect(await service.evaluate("org-1", {}, ["retired"])).toEqual([]);

    const preview = await service.preview("org-1", archived.id, {});
    expect(preview.result).toMatchObject({ value: false, reason: "flag_off" });
    expect(preview.wouldServe).toBe(false);
    publish.mockRestore();
  });

  it("serves active and inactive flags through listServing but not archived ones", async () => {
    const storage = createInMemoryFlagStorage();
    const service = createFlagService(storage);
    const publish = vi.spyOn(eventBus, "publish").mockResolvedValue(undefined);

    await service.create("org-1", { key: "on_flag", type: "boolean", defaultValue: true }, ALICE);
    const off = await service.create(
      "org-1",
      { key: "off_flag", type: "boolean", defaultValue: true },
      ALICE,
    );
    const retired = await service.create(
      "org-1",
      { key: "retired_flag", type: "boolean", defaultValue: true },
      ALICE,
    );
    await service.update("org-1", off.id, { status: "inactive" }, ALICE);
    await service.update("org-1", retired.id, { status: "inactive" }, ALICE);
    await service.archive("org-1", retired.id, ALICE);

    const serving = await storage.listServing("org-1");
    expect(serving.map((flag) => flag.key)).toEqual(["off_flag", "on_flag"]);
    expect(serving.map((flag) => flag.status)).toEqual(["inactive", "active"]);
    expect(await storage.listServingByKeys("org-1", ["off_flag", "retired_flag"])).toMatchObject([
      { key: "off_flag", offValue: false },
    ]);

    const previewOff = await service.preview("org-1", off.id, {});
    expect(previewOff).toMatchObject({
      status: "inactive",
      wouldServe: true,
      result: { value: false, reason: "flag_off" },
    });
    publish.mockRestore();
  });
});

describe("off values by flag type", () => {
  it("fixes boolean and percentage off values to false and rejects anything else", async () => {
    const storage = createInMemoryFlagStorage();
    const service = createFlagService(storage);

    const booleanFlag = await service.create(
      "org-1",
      { key: "boolean_flag", type: "boolean", defaultValue: true },
      ALICE,
    );
    expect(booleanFlag.offValue).toBe(false);

    const percentageFlag = await service.create(
      "org-1",
      { key: "percentage_flag", type: "percentage", defaultValue: true },
      ALICE,
    );
    expect(percentageFlag.offValue).toBe(false);

    await expect(
      service.create(
        "org-1",
        { key: "bad_boolean", type: "boolean", defaultValue: true, offValue: true },
        ALICE,
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      service.update("org-1", booleanFlag.id, { offValue: true }, ALICE),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("defaults a multivariate off value to defaultValue and lets the operator change it", async () => {
    const storage = createInMemoryFlagStorage();
    const service = createFlagService(storage);

    const created = await service.create(
      "org-1",
      { key: "plan", type: "multivariate", defaultValue: "pro" },
      ALICE,
    );
    expect(created.defaultValue).toBe("pro");
    expect(created.offValue).toBe("pro");
    expect(evaluate(created)).toMatchObject({ value: "pro", reason: "default_value" });

    const explicit = await service.create(
      "org-1",
      { key: "plan_explicit", type: "multivariate", defaultValue: "pro", offValue: "none" },
      ALICE,
    );
    expect(explicit.offValue).toBe("none");

    const updated = await service.update(
      "org-1",
      created.id,
      { offValue: "retired", status: "inactive" },
      ALICE,
    );
    expect(updated.offValue).toBe("retired");
    expect(evaluate(updated)).toMatchObject({ value: "retired", reason: "flag_off" });
  });

  it("creates flags with empty targeting instead of a synthesized always rule", async () => {
    const storage = createInMemoryFlagStorage();
    const service = createFlagService(storage);

    const created = await service.create(
      "org-1",
      { key: "plain_flag", type: "boolean", defaultValue: true },
      ALICE,
    );
    expect(created.targeting).toEqual([]);
  });
});

describe("the aggregate owns the lifecycle and off-value invariants", () => {
  it("derives and validates offValue in FeatureFlag.create", () => {
    const booleanFlag = FeatureFlag.create(
      "org-1",
      "entity_boolean",
      "boolean",
      "",
      true,
      undefined,
      [],
      null,
      null,
    );
    expect(booleanFlag.offValue).toBe(false);
    expect(() =>
      FeatureFlag.create("org-1", "entity_bad", "boolean", "", true, true, [], null, null),
    ).toThrow(ValidationError);
    const multivariate = FeatureFlag.create(
      "org-1",
      "entity_multi",
      "multivariate",
      "",
      "pro",
      undefined,
      [],
      null,
      null,
    );
    expect(multivariate.offValue).toBe("pro");
  });

  it("refuses to archive an On flag or to set archived through update inside the aggregate", async () => {
    const storage = createInMemoryFlagStorage();
    const service = createFlagService(storage);
    const created = await service.create(
      "org-1",
      { key: "entity_lifecycle", type: "boolean", defaultValue: true },
      ALICE,
    );

    const onEntity = FeatureFlag.fromDTO(created);
    expect(() => onEntity.archive()).toThrow(ConflictError);
    expect(() =>
      onEntity.update(undefined, undefined, undefined, undefined, "archived" as never),
    ).toThrow(ValidationError);
    expect(() =>
      onEntity.update(undefined, undefined, undefined, undefined, "bogus" as never),
    ).toThrow(ValidationError);
    await expect(
      service.update("org-1", created.id, { status: "bogus" as never }, ALICE),
    ).rejects.toBeInstanceOf(ValidationError);

    const off = await service.update("org-1", created.id, { status: "inactive" }, ALICE);
    const offEntity = FeatureFlag.fromDTO(off);
    expect(() =>
      offEntity.update(undefined, undefined, undefined, undefined, "archived" as never),
    ).toThrow(ValidationError);
    offEntity.archive();
    expect(offEntity.status).toBe("archived");
    expect(() => FeatureFlag.fromDTO(created).unarchive()).toThrow(ConflictError);
  });
});
