/**
 * External connection records, explicit grants and their `external_call` run row against a real Postgres.
 *
 * Skipped unless `DATABASE_URL` points at a migrated database. The connection/grants/run write and the grant
 * replacement/snapshot write are transactional; this suite exercises the actual SQL store and A1's `run_refs`.
 *
 *   DATABASE_URL=postgres://... pnpm exec vitest run \
 *     packages/server/src/domains/external-connections/external-connections.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { PERMISSIONS } from "@noname/auth";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import {
  type CapabilityRegistry,
  capabilityEntries,
  createCapabilityRegistry,
} from "../capabilities/registry";
import { runRefs } from "../run-tree/schema";
import { externalConnectionGrants, externalConnections } from "./schema";
import { createExternalConnectionService } from "./service";
import { createPostgresExternalConnectionStore } from "./store";
import { hashExternalConnectionToken } from "./token";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-external-connections-${randomUUID()}`;
const USER = "user-e2e";

function testRegistry(): CapabilityRegistry {
  return createCapabilityRegistry(
    capabilityEntries({
      "demo.read": {
        kind: "query",
        permission: PERMISSIONS.STOREFRONT_VIEW,
        handler: async () => ({ ok: true }),
      },
      "demo.write": {
        kind: "command",
        permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
        handler: async () => ({ ok: true }),
      },
      "demo.internal": {
        kind: "query",
        permission: PERMISSIONS.STOREFRONT_VIEW,
        exposure: "internal",
        handler: async () => ({ ok: true }),
      },
    }),
  );
}

describe.skipIf(!databaseUrl)("external connections against a real database", () => {
  let db: Database;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string, 8);
  });

  afterAll(async () => {
    await db.delete(externalConnectionGrants).where(eq(externalConnectionGrants.orgId, ORG));
    await db.delete(externalConnections).where(eq(externalConnections.orgId, ORG));
    await db.delete(runRefs).where(eq(runRefs.orgId, ORG));
  });

  function serviceWith(permissions: string[]) {
    return createExternalConnectionService({
      store: createPostgresExternalConnectionStore(db),
      registry: testRegistry(),
      isExtensionInstalled: async () => true,
      currentPermissions: async () => permissions,
      audit: () => {},
    });
  }

  it("stores only the token hash and writes connection, grants and the external_call run atomically", async () => {
    const service = serviceWith([PERMISSIONS.STOREFRONT_VIEW, PERMISSIONS.CONTENT_DRAFT_WRITE]);
    const { connection, token } = await service.create({
      orgId: ORG,
      userId: USER,
      label: "integration",
      grants: ["demo.write", "demo.read"],
    });
    const hash = hashExternalConnectionToken(token);

    const [stored] = await db
      .select()
      .from(externalConnections)
      .where(eq(externalConnections.id, connection.id))
      .limit(1);
    expect(stored?.tokenHash).toBe(hash);
    expect(stored?.tokenHash).not.toBe(token);
    expect(stored?.status).toBe("active");
    expect(stored?.createdBy).toBe(USER);

    const grants = await db
      .select()
      .from(externalConnectionGrants)
      .where(eq(externalConnectionGrants.connectionId, connection.id));
    expect(grants.map((grant) => grant.capability).sort()).toEqual(["demo.read", "demo.write"]);

    const [run] = await db.select().from(runRefs).where(eq(runRefs.id, connection.id)).limit(1);
    expect(run).toMatchObject({
      orgId: ORG,
      kind: "external_call",
      channel: "mcp",
      actorUserId: USER,
      actorAgentKind: "external",
      actorAgentId: connection.id,
      grantId: connection.id,
      effectiveCaps: ["demo.read", "demo.write"],
    });

    const resolved = await service.resolve(token);
    expect(resolved).toMatchObject({
      id: connection.id,
      orgId: ORG,
      userId: USER,
      grants: ["demo.read", "demo.write"],
      run: { runId: connection.id, rootRunId: connection.id, depth: 0 },
    });
    expect(await service.resolve(token.slice(0, -1))).toBeNull();
  });

  it("replaces grant rows and the run snapshot in one transaction and revokes immediately", async () => {
    const service = serviceWith([PERMISSIONS.STOREFRONT_VIEW, PERMISSIONS.CONTENT_DRAFT_WRITE]);
    const { connection, token } = await service.create({
      orgId: ORG,
      userId: USER,
      label: "update",
      grants: ["demo.read", "demo.write"],
    });
    const narrowed = await service.replaceGrants({
      orgId: ORG,
      userId: USER,
      connectionId: connection.id,
      grants: ["demo.read"],
    });
    expect(narrowed?.grants).toEqual(["demo.read"]);
    const grants = await db
      .select()
      .from(externalConnectionGrants)
      .where(eq(externalConnectionGrants.connectionId, connection.id));
    expect(grants.map((grant) => grant.capability)).toEqual(["demo.read"]);
    const [run] = await db.select().from(runRefs).where(eq(runRefs.id, connection.id)).limit(1);
    expect(run?.effectiveCaps).toEqual(["demo.read"]);

    const revoked = await service.revoke(ORG, USER, connection.id);
    expect(revoked?.status).toBe("revoked");
    expect(await service.resolve(token)).toBeNull();
    expect((await service.revoke(ORG, USER, connection.id))?.revokedAt?.getTime()).toBe(
      revoked?.revokedAt?.getTime(),
    );
    await expect(
      service.replaceGrants({
        orgId: ORG,
        userId: USER,
        connectionId: connection.id,
        grants: ["demo.read"],
      }),
    ).rejects.toMatchObject({ code: "EXTERNAL_CONNECTION_REVOKED" });
  });

  it("rechecks revocation under the grant-update lock on the real store", async () => {
    const store = createPostgresExternalConnectionStore(db);
    let gate: Promise<void> | null = null;
    let release: (() => void) | null = null;
    let entered: (() => void) | null = null;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const service = createExternalConnectionService({
      store,
      registry: testRegistry(),
      isExtensionInstalled: async () => true,
      currentPermissions: async () => {
        if (gate) {
          entered?.();
          await gate;
        }
        return [PERMISSIONS.STOREFRONT_VIEW, PERMISSIONS.CONTENT_DRAFT_WRITE];
      },
      audit: () => {},
    });
    const { connection } = await service.create({
      orgId: ORG,
      userId: USER,
      label: "race",
      grants: ["demo.read"],
    });
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const replacing = service.replaceGrants({
      orgId: ORG,
      userId: USER,
      connectionId: connection.id,
      grants: ["demo.read", "demo.write"],
    });
    await enteredPromise;
    await service.revoke(ORG, USER, connection.id);
    release?.();
    await expect(replacing).rejects.toMatchObject({
      code: "EXTERNAL_CONNECTION_REVOKED",
      httpStatus: 409,
    });
    const grants = await db
      .select()
      .from(externalConnectionGrants)
      .where(eq(externalConnectionGrants.connectionId, connection.id));
    expect(grants.map((grant) => grant.capability)).toEqual(["demo.read"]);
  });

  it("reports exactly one winner for concurrent revocation CAS calls", async () => {
    const store = createPostgresExternalConnectionStore(db);
    const service = serviceWith([PERMISSIONS.STOREFRONT_VIEW, PERMISSIONS.CONTENT_DRAFT_WRITE]);
    const { connection } = await service.create({
      orgId: ORG,
      userId: USER,
      label: "revoke cas",
      grants: ["demo.read"],
    });
    const [first, second] = await Promise.all([
      store.revoke(ORG, connection.id, USER, new Date()),
      store.revoke(ORG, connection.id, USER, new Date()),
    ]);
    expect([first, second].filter((result) => result?.won)).toHaveLength(1);
  });
});
