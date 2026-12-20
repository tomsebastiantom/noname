import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import {
  type CapabilityRegistry,
  capabilityEntries,
  createCapabilityRegistry,
} from "../capabilities/registry";
import { createExternalConnectionService } from "./service";
import { createMemoryExternalConnectionStore } from "./store";
import { EXTERNAL_CONNECTION_TOKEN_PREFIX, hashExternalConnectionToken } from "./token";
import type { ExternalConnectionAuditEvent } from "./types";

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
      "demo.extension": {
        kind: "query",
        permission: PERMISSIONS.STOREFRONT_VIEW,
        extension: "commerce",
        handler: async () => ({ ok: true }),
      },
    }),
  );
}

const ORG = "org-1";
const OTHER_ORG = "org-2";
const USER = "user-1";
const OTHER_USER = "user-2";
const NOW = new Date("2026-12-20T00:00:00.000Z");

function harness(
  options: { permissions?: Map<string, string[]>; extensionInstalled?: boolean } = {},
) {
  const store = createMemoryExternalConnectionStore();
  const permissions =
    options.permissions ??
    new Map<string, string[]>([
      [USER, [PERMISSIONS.STOREFRONT_VIEW, PERMISSIONS.CONTENT_DRAFT_WRITE]],
      [OTHER_USER, [PERMISSIONS.STOREFRONT_VIEW]],
    ]);
  const events: ExternalConnectionAuditEvent[] = [];
  let now = NOW;
  let extensionInstalled = options.extensionInstalled ?? true;
  const service = createExternalConnectionService({
    store,
    registry: testRegistry(),
    isExtensionInstalled: async () => extensionInstalled,
    currentPermissions: async (_orgId, actor) => permissions.get(actor.userId ?? "") ?? [],
    audit: (event) => {
      events.push(event);
    },
    now: () => now,
  });
  return {
    service,
    store,
    permissions,
    events,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    setExtensionInstalled: (value: boolean) => {
      extensionInstalled = value;
    },
  };
}

describe("external connection lifecycle (AR-B3)", () => {
  it("creates a connection with a one-time token and stores only its hash", async () => {
    const { service, store, events } = harness();
    const { connection, token } = await service.create({
      orgId: ORG,
      userId: USER,
      label: "  CLI agent  ",
      grants: ["demo.write", "demo.read"],
    });
    expect(token.startsWith(EXTERNAL_CONNECTION_TOKEN_PREFIX)).toBe(true);
    expect(connection).toMatchObject({
      orgId: ORG,
      userId: USER,
      createdBy: USER,
      label: "CLI agent",
      status: "active",
      revokedAt: null,
      grants: ["demo.read", "demo.write"],
    });
    expect(JSON.stringify(connection)).not.toContain(token);
    expect(JSON.stringify(connection)).not.toContain("tokenHash");

    const hash = hashExternalConnectionToken(token);
    expect(await store.findByTokenHash(hash)).toMatchObject({ id: connection.id, userId: USER });
    // The plaintext is not a lookup key: only its hash is persisted.
    expect(await store.findByTokenHash(token)).toBeNull();

    const listed = await service.list(ORG, USER);
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(JSON.stringify(listed)).not.toContain(hash);
    expect(JSON.stringify(events)).not.toContain(token);
    expect(JSON.stringify(events)).not.toContain(hash);
    expect(events.map((event) => event.action)).toEqual(["external_connection.created"]);
  });

  it("creates an external_call session run with the A1 snapshot and actor attribution", async () => {
    const { service, store } = harness();
    const { connection } = await service.create({
      orgId: ORG,
      userId: USER,
      label: "session",
      grants: ["demo.write", "demo.read", "demo.extension"],
    });
    const run = await store.getRun(ORG, connection.id);
    expect(run).toMatchObject({
      id: connection.id,
      orgId: ORG,
      kind: "external_call",
      channel: "mcp",
      actorUserId: USER,
      actorAgentKind: "external",
      actorAgentId: connection.id,
      grantId: connection.id,
      effectiveCaps: ["demo.extension", "demo.read", "demo.write"],
    });
  });

  it("allows an empty explicit grant list (default deny)", async () => {
    const { service, store } = harness();
    const { connection, token } = await service.create({
      orgId: ORG,
      userId: USER,
      label: "empty",
    });
    expect(connection.grants).toEqual([]);
    expect((await store.getRun(ORG, connection.id))?.effectiveCaps).toEqual([]);
    expect((await service.resolve(token))?.grants).toEqual([]);
  });

  it("rejects unknown, wildcard, internal-only, disabled and over-ceiling grants", async () => {
    const { service, permissions, setExtensionInstalled } = harness();
    await expect(
      service.create({ orgId: ORG, userId: USER, label: "x", grants: ["demo.missing"] }),
    ).rejects.toMatchObject({ code: "EXTERNAL_CONNECTION_UNKNOWN_CAPABILITY", httpStatus: 422 });
    await expect(
      service.create({ orgId: ORG, userId: USER, label: "x", grants: ["*"] }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", httpStatus: 400 });
    await expect(
      service.create({ orgId: ORG, userId: USER, label: "x", grants: ["demo.internal"] }),
    ).rejects.toMatchObject({
      code: "EXTERNAL_CONNECTION_CAPABILITY_NOT_EXTERNAL",
      httpStatus: 422,
    });
    setExtensionInstalled(false);
    await expect(
      service.create({ orgId: ORG, userId: USER, label: "x", grants: ["demo.extension"] }),
    ).rejects.toMatchObject({
      code: "EXTERNAL_CONNECTION_CAPABILITY_DISABLED",
      httpStatus: 422,
    });
    setExtensionInstalled(true);
    permissions.set(OTHER_USER, [PERMISSIONS.STOREFRONT_VIEW]);
    await expect(
      service.create({ orgId: ORG, userId: OTHER_USER, label: "x", grants: ["demo.write"] }),
    ).rejects.toMatchObject({
      code: "EXTERNAL_CONNECTION_PERMISSION_CEILING",
      httpStatus: 403,
    });
  });

  it("lists and revokes only the owner's connections; revocation is immediate and idempotent", async () => {
    const { service, events, advance } = harness();
    const { connection, token } = await service.create({
      orgId: ORG,
      userId: USER,
      label: "owned",
      grants: ["demo.read"],
    });
    expect(await service.list(ORG, OTHER_USER)).toEqual([]);
    expect(await service.list(OTHER_ORG, USER)).toEqual([]);
    expect(await service.resolve(token)).not.toBeNull();

    expect(await service.revoke(ORG, OTHER_USER, connection.id)).toBeNull();
    const revoked = await service.revoke(ORG, USER, connection.id);
    expect(revoked).toMatchObject({ id: connection.id, status: "revoked" });
    expect(revoked?.revokedAt?.toISOString()).toBe(NOW.toISOString());
    advance(60_000);
    const again = await service.revoke(ORG, USER, connection.id);
    expect(again?.revokedAt?.toISOString()).toBe(NOW.toISOString());
    expect(events.filter((event) => event.action === "external_connection.revoked")).toHaveLength(
      1,
    );
    expect(await service.resolve(token)).toBeNull();
    expect((await service.list(ORG, USER))[0]?.status).toBe("revoked");
  });

  it("rejects an expiry in the past and stops resolving once it passes", async () => {
    const { service, advance } = harness();
    await expect(
      service.create({
        orgId: ORG,
        userId: USER,
        label: "past",
        expiresAt: new Date(NOW.getTime() - 1),
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const { token } = await service.create({
      orgId: ORG,
      userId: USER,
      label: "future",
      grants: ["demo.read"],
      expiresAt: new Date(NOW.getTime() + 60_000),
    });
    expect(await service.resolve(token)).not.toBeNull();
    advance(60_001);
    expect(await service.resolve(token)).toBeNull();
  });

  it("replaces grants and the run snapshot together; removal and permission loss take effect", async () => {
    const { service, store, permissions } = harness();
    const { connection, token } = await service.create({
      orgId: ORG,
      userId: USER,
      label: "grants",
      grants: ["demo.read", "demo.write"],
    });
    const narrowed = await service.replaceGrants({
      orgId: ORG,
      connectionId: connection.id,
      userId: USER,
      grants: ["demo.read"],
    });
    expect(narrowed?.grants).toEqual(["demo.read"]);
    expect((await service.resolve(token))?.grants).toEqual(["demo.read"]);
    expect((await store.getRun(ORG, connection.id))?.effectiveCaps).toEqual(["demo.read"]);

    const widened = await service.replaceGrants({
      orgId: ORG,
      connectionId: connection.id,
      userId: USER,
      grants: ["demo.read", "demo.write"],
    });
    expect(widened?.grants).toEqual(["demo.read", "demo.write"]);
    expect((await store.getRun(ORG, connection.id))?.effectiveCaps).toEqual([
      "demo.read",
      "demo.write",
    ]);

    // Losing the role behind demo.write removes it from the ceiling on the next grant write.
    permissions.set(USER, [PERMISSIONS.STOREFRONT_VIEW]);
    await expect(
      service.replaceGrants({
        orgId: ORG,
        connectionId: connection.id,
        userId: USER,
        grants: ["demo.read", "demo.write"],
      }),
    ).rejects.toMatchObject({ code: "EXTERNAL_CONNECTION_PERMISSION_CEILING" });
  });

  it("refuses grant changes on a revoked connection and refuses another user's connection", async () => {
    const { service } = harness();
    const { connection } = await service.create({
      orgId: ORG,
      userId: USER,
      label: "revoked",
      grants: ["demo.read"],
    });
    expect(
      await service.replaceGrants({
        orgId: ORG,
        connectionId: connection.id,
        userId: OTHER_USER,
        grants: [],
      }),
    ).toBeNull();
    await service.revoke(ORG, USER, connection.id);
    await expect(
      service.replaceGrants({
        orgId: ORG,
        connectionId: connection.id,
        userId: USER,
        grants: ["demo.read"],
      }),
    ).rejects.toMatchObject({ code: "EXTERNAL_CONNECTION_REVOKED", httpStatus: 409 });
  });
});
