/**
 * RFC-WORKFLOW-006 §7 step 2 against a **real `machine_definition_versions` read**.
 *
 * The plan itself is pure and covered without a database (`backfill-plan.test.ts`, `translate-backfill.test.ts`). What
 * only a database can prove is the **read**: that every version of a machine is returned (not only the head), ordered so
 * the plan's running ledger decides v1 before v2, with the pinned version's definition intact — and that the plan's
 * gates (`refused === []`, `collisions === []`, parity green) are computed over the rows the table actually holds.
 *
 * Skipped unless `DATABASE_URL` points at a live database with `db:migrate` applied — the repo's unit tests never touch a
 * database. Run:
 *
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/domains/workflows/backfill-read.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import type { MachineDefinition } from "@noname/contracts";
import { cartMachineDefinition } from "@noname/verticals/commerce/machines";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import {
  createMachineDefinitionVersionReader,
  createMachineInstancePinnedCounter,
} from "../machines/adapters/postgres";
import { machineDefinitionVersions, machineInstances } from "../machines/schema";
import { machineVersionMapping, planBackfillOverStores } from "./backfill-plan";
import { createMemoryWorkflowStore } from "./memory-store";
import { COMMERCE_GUARD_TRANSLATIONS } from "./translate-test-helpers";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-backfill-${randomUUID()}`;
const ORG_REFUSED = `e2e-backfill-refused-${randomUUID()}`;

/** v2 archives a paid order — a real change, so the two versions are different documents (see `backfill-plan.test.ts`). */
const cartV2Definition: MachineDefinition = {
  name: "cart",
  initial: "active",
  version: 2,
  states: {
    ...cartMachineDefinition.states,
    paid: {
      on: {
        ...(cartMachineDefinition.states.paid?.on ?? {}),
        ARCHIVE_ORDER: { target: "archived" },
      },
    },
    archived: { final: true },
  },
};

/** A definition the target model cannot express: the engine itself rejects entry actions. */
const unexpressible: MachineDefinition = {
  name: "has-actions",
  initial: "a",
  states: {
    a: { entry: ["notify"], on: { GO: { target: "b" } } },
    b: { final: true },
  } as MachineDefinition["states"],
};

const storedShape = (definition: MachineDefinition) => ({
  name: definition.name,
  initial: definition.initial,
  states: definition.states,
});

describe.skipIf(!databaseUrl)("backfill: the plan over a real definition-version read", () => {
  let db: Database;

  beforeAll(async () => {
    db = createDatabase(databaseUrl as string);
    await db.insert(machineDefinitionVersions).values([
      {
        orgId: ORG,
        name: "cart",
        version: 1,
        definition: storedShape(cartMachineDefinition),
      },
      { orgId: ORG, name: "cart", version: 2, definition: storedShape(cartV2Definition) },
      {
        orgId: ORG_REFUSED,
        name: "has-actions",
        version: 1,
        definition: storedShape(unexpressible),
      },
    ]);
  });

  afterAll(async () => {
    // The org ids are unique per run, so a cleanup failure cannot poison another run.
    await db.delete(machineDefinitionVersions).where(eq(machineDefinitionVersions.orgId, ORG));
    await db
      .delete(machineDefinitionVersions)
      .where(eq(machineDefinitionVersions.orgId, ORG_REFUSED));
  });

  it("reads every version of a machine, ordered, with each pinned definition intact", async () => {
    const reader = createMachineDefinitionVersionReader(db);
    const { rows, truncated } = await reader.listDefinitionVersions(ORG);

    expect(truncated).toBe(false);
    expect(rows.map((row) => [row.name, row.version])).toEqual([
      ["cart", 1],
      ["cart", 2],
    ]);
    // The version the row carries is on the definition the reader returns — that field is what the plan's `identity`
    // (`<machine>/v<version>/<event>`) and the mapping are keyed by.
    expect(rows[0]?.definition.version).toBe(1);
    expect(rows[1]?.definition.version).toBe(2);
    // v1 is still v1: v2's new state did not leak into the pinned version's document set.
    expect(rows[0]?.definition.states.paid?.on).not.toHaveProperty("ARCHIVE_ORDER");
    expect(rows[1]?.definition.states.paid?.on).toHaveProperty("ARCHIVE_ORDER");
  });

  it("bounds the read and says so, rather than planning for part of the estate", async () => {
    const reader = createMachineDefinitionVersionReader(db);
    const { rows, truncated } = await reader.listDefinitionVersions(ORG, 1);
    expect(rows).toHaveLength(1);
    expect(truncated).toBe(true);
  });

  it("plans the real rows with every gate green, and maps machine versions to workflow versions", async () => {
    const result = await planBackfillOverStores(
      {
        sources: createMachineDefinitionVersionReader(db),
        // No workflow definitions exist yet for this org: the plan is the whole migration, not a re-run.
        targets: createMemoryWorkflowStore(),
        guards: COMMERCE_GUARD_TRANSLATIONS,
      },
      [ORG],
    );

    expect(result.plan.dryRun).toBe(true);
    expect(result.plan.sources).toBe(2);
    expect(result.plan.refused).toEqual([]);
    expect(result.plan.collisions).toEqual([]);
    expect(result.plan.declaredDifferences.length).toBeGreaterThan(0);
    expect(result.truncatedOrgs).toEqual([]);
    expect(result.gates).toEqual({
      refusedEmpty: true,
      collisionsEmpty: true,
      parityGreen: true,
      estateComplete: true,
      ok: true,
    });
    // The parity harness judged both versions, not just the head.
    expect(result.parity.map((row) => [row.machineVersion, row.ok, row.translated])).toEqual([
      [1, true, true],
      [2, true, true],
    ]);
    expect(result.parity.every((row) => row.assertions > 0)).toBe(true);

    const mapping = machineVersionMapping(result.plan);
    expect(
      mapping
        .filter((entry) => entry.machineVersion === 1)
        .every((entry) => entry.action === "create" && entry.workflowVersion === 1),
    ).toBe(true);
    expect(
      mapping.filter((entry) => entry.machineVersion === 2 && entry.event !== "ARCHIVE_ORDER"),
    ).not.toHaveLength(0);
    expect(
      mapping
        .filter((entry) => entry.machineVersion === 2 && entry.event !== "ARCHIVE_ORDER")
        .every((entry) => entry.action === "new-version" && entry.workflowVersion === 2),
    ).toBe(true);
  });

  it("fails the refused gate over real rows instead of planning around the definition", async () => {
    const result = await planBackfillOverStores(
      {
        sources: createMachineDefinitionVersionReader(db),
        targets: createMemoryWorkflowStore(),
        guards: COMMERCE_GUARD_TRANSLATIONS,
      },
      [ORG_REFUSED],
    );

    expect(result.plan.refused).toHaveLength(1);
    expect(result.plan.refused[0]).toMatchObject({ machine: "has-actions", machineVersion: 1 });
    expect(result.gates.refusedEmpty).toBe(false);
    expect(result.gates.ok).toBe(false);
  });

  it("counts live instances pinned to a version, excluding the states that will never transition (P1-3)", async () => {
    // The retirement blast radius depends on this count being "will still try to transition", not "rows exist": a
    // completed order sitting in a final state must not inflate it.
    const ORG_INSTANCES = `e2e-backfill-instances-${randomUUID()}`;
    try {
      await db.insert(machineInstances).values([
        {
          orgId: ORG_INSTANCES,
          machineName: "cart",
          currentState: "awaiting_payment",
          context: {},
          revision: 1,
          definitionVersion: 1,
        },
        {
          orgId: ORG_INSTANCES,
          machineName: "cart",
          currentState: "active",
          context: {},
          revision: 1,
          definitionVersion: 1,
        },
        {
          orgId: ORG_INSTANCES,
          machineName: "cart",
          currentState: "cancelled",
          context: {},
          revision: 2,
          definitionVersion: 1,
        },
        // A different version must not be counted: the pin is the whole point.
        {
          orgId: ORG_INSTANCES,
          machineName: "cart",
          currentState: "active",
          context: {},
          revision: 1,
          definitionVersion: 2,
        },
      ]);

      const counter = createMachineInstancePinnedCounter(db);
      await expect(counter.countPinnedTo(ORG_INSTANCES, "cart", 1, ["cancelled"])).resolves.toBe(2);
      // With no terminal states excluded, the count is every row pinned to that version.
      await expect(counter.countPinnedTo(ORG_INSTANCES, "cart", 1, [])).resolves.toBe(3);
      await expect(counter.countPinnedTo(ORG_INSTANCES, "cart", 2, [])).resolves.toBe(1);
    } finally {
      await db.delete(machineInstances).where(eq(machineInstances.orgId, ORG_INSTANCES));
    }
  });
});
