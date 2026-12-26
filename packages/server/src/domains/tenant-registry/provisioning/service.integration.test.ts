/**
 * G3, against a real Postgres: a run's step write must merge, never replace the map it read.
 *
 * The defect was invisible to a unit test with an idealised fake, because it is a *second writer* problem: the run
 * reads `tenant_provisioning` at the top, spends the run against the IdP, and the owner invite (a separate action)
 * merges its own step inside that window. A whole-map write — `update(orgId, { steps: { ...record.steps, directory } })`
 * — then makes the snapshot true again, and the tenant reaches `ready` with no `invite` key: exactly what the G3 walk
 * saw. Only the database can prove the fix, because the merge is `steps || patch` evaluated by Postgres.
 *
 * The interleaving is driven from `ensureLayouts`, the last thing the run does before its terminal write: the invite
 * merges there, so the write under test always happens with a snapshot that predates it.
 *
 * Skipped unless `DATABASE_URL` points at a database with `db:migrate` applied:
 *
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:30432/noname_l35 \
 *     pnpm vitest run packages/server/src/domains/tenant-registry/provisioning/service.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import { createTenantProvisioningStore } from "./adapters/postgres";
import { createTenantProvisioningService } from "./service";

const databaseUrl = process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);

describe.skipIf(!databaseUrl)("provisioning step writes against a real database (G3)", () => {
  let db: Database;
  let store: ReturnType<typeof createTenantProvisioningStore>;
  const orgIds: string[] = [];

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    store = createTenantProvisioningStore(db);
  });

  afterAll(async () => {
    for (const orgId of orgIds) {
      await db.execute(sql`delete from tenant_provisioning where org_id = ${orgId}`);
    }
    await db.$client.end({ timeout: 5 });
  });

  /** The raw jsonb the row holds, read without the adapter's mapping — the write under test is Postgres's. */
  async function storedSteps(orgId: string) {
    const rows = (await db.execute(
      sql`select steps from tenant_provisioning where org_id = ${orgId}`,
    )) as unknown as Array<{ steps: Record<string, { status?: string; at?: string }> }>;
    return rows[0]?.steps;
  }

  /**
   * A complete provisioning service over the real store, with the IdP and the directory replaced by stubs (an
   * external IdP is not something a lane may call) and `ensureLayouts` as the hook where the invite lands.
   */
  function stack(layouts: { missing: string[] }) {
    const directory = {
      upsert: vi.fn(async () => {}),
      list: vi.fn(async () => []),
      setStatus: vi.fn(async () => {}),
    };
    const provisioner = {
      ensureOrg: vi.fn(async (slug: string) => ({ orgId: `org-${slug}`, created: false })),
      retireOrg: vi.fn(async () => ({ retired: false })),
      ensureActiveHumanAdmin: vi.fn(async () => ({ userId: "owner-user" })),
      ensureFirstAdmin: vi.fn(async () => ({ userId: "owner-user" })),
      ensurePlatformOperator: vi.fn(async () => ({ userId: "platform-op" })),
      deactivateEvalAccount: vi.fn(async () => ({ deactivated: true })),
      ensureProjectGrant: vi.fn(async () => undefined),
      ensureEvalAccount: vi.fn(async () => ({ userId: "eval-user" })),
    };
    /** The timestamp the invite itself wrote — the value that must survive, not a copy the run produced. */
    let invitedAt: string | null = null;
    const service = createTenantProvisioningService(
      store,
      directory,
      provisioner,
      // No queue: the test calls `run` itself, which is the same body the worker drives.
      undefined,
      undefined,
      async (orgId: string) => {
        // The second writer, landing after the run read its record: the real `invite`, real `mergeStep`.
        const invited = await service.invite(orgId, "owner@example.test");
        invitedAt = invited.steps.invite?.at ?? null;
        return {
          created: layouts.missing.length === 0 ? ["home"] : [],
          present: [],
          conflicts: [],
          missing: layouts.missing,
          productDocs: [],
        };
      },
      async (_orgId: string, input: { defaultLocale: string | null; slug: string | null }) => ({
        defaultLocale: input.defaultLocale ?? "en-US",
        initialized: input.defaultLocale !== null,
        slug: input.slug,
      }),
    );
    return { service, directory, provisioner, invitedAt: () => invitedAt };
  }

  async function seeded(slug: string) {
    const orgId = `org-${slug}`;
    orgIds.push(orgId);
    await store.create({
      orgId,
      slug,
      defaultLocale: "en-US",
      idempotencyKey: `${slug}:${orgId}`,
      requestedBy: "test",
    });
    return orgId;
  }

  it("keeps the invite step when the run's terminal write lands after it", async () => {
    const slug = `g3-ready-${RUN}`;
    const orgId = await seeded(slug);
    const provisioning = stack({ missing: [] });

    const done = await provisioning.service.run(orgId);

    expect(done.state).toBe("ready");
    expect(done.steps.directory?.status).toBe("done");
    expect(done.steps.layouts?.status).toBe("done");
    expect(done.steps.invite?.status).toBe("done");
    expect(provisioning.invitedAt()).toBeTruthy();

    // Read back from the row itself: the invite is there, with the timestamp the invite wrote — not a copy the run
    // made. The parent code erased the key here: `ready` with `directory/identity/eval_account/layouts` only.
    const stored = await storedSteps(orgId);
    expect(stored?.invite).toEqual({
      status: "done",
      at: provisioning.invitedAt(),
      detail: { userId: "owner-user", email: "owner@example.test" },
    });
    expect(Object.keys(stored ?? {}).sort()).toEqual(
      [
        "directory",
        "eval_account",
        "identity",
        "invite",
        "layouts",
        "notification_templates",
        "site_locale",
      ].sort(),
    );
  });

  it("keeps the invite step when the run fails after it", async () => {
    const slug = `g3-failed-${RUN}`;
    const orgId = await seeded(slug);
    const provisioning = stack({ missing: ["home"] });

    await expect(provisioning.service.run(orgId)).rejects.toThrow("layout defaults incomplete");

    const row = await store.get(orgId);
    expect(row?.state).toBe("failed");
    expect(row?.steps.layouts?.status).toBe("failed");
    // The failure branch wrote the map too; it must not have taken the invite with it.
    expect(row?.steps.invite).toEqual({
      status: "done",
      at: provisioning.invitedAt(),
      detail: { userId: "owner-user", email: "owner@example.test" },
    });
    const stored = await storedSteps(orgId);
    expect(stored?.invite?.status).toBe("done");
    expect(stored?.directory?.status).toBe("done");
  });
});
