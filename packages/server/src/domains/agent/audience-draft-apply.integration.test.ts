/**
 * Applying an `audience` draft through the agent review path, against a real database (DEF-WF-1).
 *
 * The unit test proves the applier calls the audience service's atomic authoring method with the reviewer as the
 * actor. This proves what the unit test cannot: apply commits the definition and its version **together**, the version
 * row carries a non-null `created_by`, and an apply that fails leaves **no orphan definition** behind. On the parent
 * (two separate writes, no actor) the first case fails with the 23502 walk-f reproduced and the second leaves
 * `audience_definitions` holding a definition with no version.
 *
 * It also carries the migration-0060 test (L54, walk-f DEF-WG-1): the audience assignment-history insert, which every
 * membership write performs immediately after the assignment (`audiences/adapters/postgres.ts` `completeActivity`). That
 * write is the agent's audience flow's last live step, and this file is the agent domain's real-database home, so the
 * parent-failing column check lives beside it instead of inventing a second DB-test harness.
 *
 * Skipped unless `DATABASE_URL` points at a migrated database.
 */
import { randomUUID } from "node:crypto";
import { PERMISSIONS } from "@noname/auth";
import { AGENT_DRAFT_KINDS } from "@noname/contracts";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { createActivityTypeRegistry } from "../audiences/activity-registry";
import { createPostgresAudienceStorage } from "../audiences/adapters/postgres";
import {
  audienceAssignmentHistory,
  audienceAuditLog,
  audienceDefinitions,
  audienceDefinitionVersions,
} from "../audiences/schema";
import { createAudienceService } from "../audiences/service";
import { createPostgresAgentTaskStorage } from "./adapters/postgres";
import { createAgentDraftAppliers } from "./draft/appliers";
import { createAgentDraftService } from "./draft/service";
import { agentDrafts } from "./schema";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-audience-apply-${randomUUID()}`;
const ACTOR = { userId: "user-1", permissions: [PERMISSIONS.TENANT_MANAGE] };
const AGENT_AUDIT = { actorType: "agent" as const, actorId: "agent-1" };
const HUMAN_AUDIT = { actorType: "human" as const, actorId: "user-1" };

/** The canned walk-f W-F4-2 rule: the same shape the tool proposes and the walk recorded. */
const RULE = {
  activityType: "forms.submitted",
  activityVersion: 1,
  condition: {
    all: [
      { field: "form_version", operator: "gte", value: 1 },
      { field: "consent_granted", operator: "equals", value: true },
    ],
  },
  action: "assign",
  expiry: { afterMs: 2_592_000_000 },
} as const;

function activityRegistry() {
  const registry = createActivityTypeRegistry();
  registry.register({
    type: "forms.submitted",
    version: 1,
    fields: {
      form_version: { type: "number", operators: ["gte", "equals"] },
      consent_granted: { type: "boolean", operators: ["equals"] },
    },
    validateFacts: (facts): facts is Record<string, unknown> =>
      Boolean(facts) && typeof facts === "object",
  });
  return registry;
}

describe.skipIf(!databaseUrl)("an audience draft applies through one audited write", () => {
  let db: Database;
  let drafts: ReturnType<typeof createAgentDraftService>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    drafts = createAgentDraftService({
      storage: createPostgresAgentTaskStorage(db),
      appliers: createAgentDraftAppliers({
        audiences: createAudienceService(createPostgresAudienceStorage(db), activityRegistry(), {
          readEnabledLocales: async () => [],
        }),
      }),
    });
  });

  afterAll(async () => {
    await db.delete(audienceAssignmentHistory).where(eq(audienceAssignmentHistory.orgId, ORG));
    await db.delete(audienceDefinitionVersions).where(eq(audienceDefinitionVersions.orgId, ORG));
    await db.delete(audienceDefinitions).where(eq(audienceDefinitions.orgId, ORG));
    await db.delete(audienceAuditLog).where(eq(audienceAuditLog.orgId, ORG));
    await db.delete(agentDrafts).where(eq(agentDrafts.orgId, ORG));
    await db.$client.end({ timeout: 5 });
  });

  it("applies the canned rule, creating definition and version together with the reviewer as created_by", async () => {
    const created = await drafts.create(
      ORG,
      {
        kind: "audience",
        summary: 'Audience "repeat-buyers-60d"',
        payload: { operation: "create", audienceKey: "repeat-buyers-60d", ...RULE },
      },
      AGENT_AUDIT,
    );
    await drafts.approve(ORG, created.id, ACTOR, HUMAN_AUDIT);

    // The walk's apply: it used to answer 500 (`null value in column "created_by"`). It now answers with the ref the
    // route projects, and the row it names exists.
    const applied = await drafts.apply(ORG, created.id, ACTOR, HUMAN_AUDIT);
    expect(applied.status).toBe("applied");
    expect(applied.appliedRef).toBe("repeat-buyers-60d@v1");

    const versions = await db
      .select()
      .from(audienceDefinitionVersions)
      .where(
        and(
          eq(audienceDefinitionVersions.orgId, ORG),
          eq(audienceDefinitionVersions.audienceKey, "repeat-buyers-60d"),
        ),
      );
    expect(versions).toHaveLength(1);
    expect(versions[0]?.version).toBe(1);
    expect(versions[0]?.createdBy).toBe("user-1");
    expect(versions[0]?.status).toBe("draft");

    // One definition, and it is the version's home rather than an orphan.
    const definitions = await db
      .select()
      .from(audienceDefinitions)
      .where(eq(audienceDefinitions.orgId, ORG));
    expect(definitions.filter((row) => row.key === "repeat-buyers-60d")).toHaveLength(1);

    // The definition's creation is audited once, in the same unit as the version.
    const audit = await db.select().from(audienceAuditLog).where(eq(audienceAuditLog.orgId, ORG));
    expect(audit.map((row) => row.action).sort()).toEqual([
      "definition.created",
      "version.created",
    ]);
  });

  it("leaves no orphan definition when the version cannot be written", async () => {
    const created = await drafts.create(
      ORG,
      {
        kind: "audience",
        summary: 'Audience "unbranded-rule"',
        payload: {
          operation: "create",
          audienceKey: "unbranded-rule",
          ...RULE,
          // A condition the registered activity type does not have: the domain validator refuses the version.
          condition: { all: [{ field: "not_a_field", operator: "equals", value: 1 }] },
        },
      },
      AGENT_AUDIT,
    );
    await drafts.approve(ORG, created.id, ACTOR, HUMAN_AUDIT);

    await expect(drafts.apply(ORG, created.id, ACTOR, HUMAN_AUDIT)).rejects.toThrow(/not_a_field/);

    const orphans = await db
      .select()
      .from(audienceDefinitions)
      .where(
        and(eq(audienceDefinitions.orgId, ORG), eq(audienceDefinitions.key, "unbranded-rule")),
      );
    // The parent left a `draft` definition with no version here; the definition is only written in the version's
    // transaction, so nothing is published for a version that does not exist.
    expect(orphans).toEqual([]);
  });

  it("has a database label for every draft kind the contract names (the 0059 enum migration)", async () => {
    // DEF-WF-2: the DB enum was created with the pre-L34 vocabulary while `AGENT_DRAFT_KINDS` already named
    // `aggregate_type`, so an aggregate draft's insert failed. On a database at 0058 this assertion is red.
    const rows = await db.execute(
      sql`select e.enumlabel as label from pg_type t join pg_enum e on e.enumtypid = t.oid where t.typname = 'agent_draft_kind'`,
    );
    const labels = (rows as unknown as Array<{ label: string }>).map((row) => row.label);
    for (const kind of AGENT_DRAFT_KINDS) expect(labels).toContain(kind);
    // Additive, not a rename: rows created before L34 keep their historical label (recorded in L52's ledger).
  });

  it("accepts the assignment-history row every membership write inserts (the 0060 rename)", async () => {
    // DEF-WG-1 (walk-g): the DDL said `audience_assignment_history.definition_version` while `audiences/adapters/
    // postgres.ts` (completeActivity) and `audiences/schema.ts` already wrote `type_version`, so every membership write
    // failed `42703 column "type_version" does not exist` and rolled the whole assigning transaction back. 0058 renamed
    // the column on `audience_assignments` and missed this table; 0060 renames it here.
    //
    // This assertion is red on a database migrated to 0059 (the insert cannot name the column) and green at 0060. It
    // inserts through the schema's own column mapping, so it fails for the same reason the adapter did.
    const suffix = randomUUID();
    const values = {
      orgId: ORG,
      userId: `user-${suffix}`,
      audienceKey: `audience-${suffix}`,
      activityId: `activity-${suffix}`,
      typeVersion: 1,
      action: "assign",
      occurredAt: new Date("2026-12-09T00:00:00.000Z"),
    };
    await db.insert(audienceAssignmentHistory).values(values);

    const rows = await db
      .select()
      .from(audienceAssignmentHistory)
      .where(eq(audienceAssignmentHistory.activityId, values.activityId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.typeVersion).toBe(1);
    expect(rows[0]?.action).toBe("assign");
  });
});
