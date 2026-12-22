import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * §6.4: "An agent may propose; it may not promote."
 *
 * This suite deliberately does **not** mock `denyUnless`: it runs the real helper (which refuses `type: "agent"`
 * after the permission check) against a mocked `requireActorPermission`, so the split the gate route relies on is
 * pinned where it actually lives instead of being re-implemented by a double.
 */
vi.mock("../../../kernel/auth/http/guards", () => ({
  requireActorPermission: vi.fn(),
  requireAuthenticatedUser: vi.fn(),
  requirePermission: vi.fn(),
  requireHumanPermission: vi.fn(),
}));

vi.mock("../../../kernel/auth/zitadel/authorizations", () => ({
  listProjectAuthorizations: vi.fn(async () => []),
}));

vi.mock("../../../kernel/auth/http/platform-guard", () => ({
  requirePlatformOperator: vi.fn(),
}));

vi.mock("../migration-policy", () => ({
  assertMigrationsPromotable: vi.fn(),
}));

import { ORG_ID_KEY, USER_ID_KEY } from "../../../platform/org";
import { requireActorPermission } from "../../auth/http/middleware";
import type { EvidenceRecord, EvidenceRecordInput, EvidenceService } from "../../evidence/ports";
import { createReleaseGateService } from "../gate-service";
import type { ReleaseDTO } from "../ports";
import { createReleaseRoutes } from "./api";

const PLATFORM_ORG = "platform-org";

function release(): ReleaseDTO {
  const now = new Date("2026-11-30T10:00:00.000Z");
  return {
    id: "rel-1",
    orgId: PLATFORM_ORG,
    platformVersion: "1.0.0",
    checksVersion: "c1",
    state: "ready",
    contractRelease: false,
    createdBy: "operator-1",
    createdAt: now,
    updatedAt: now,
    artifacts: [
      {
        id: "art-1",
        releaseId: "rel-1",
        kind: "client_bundle",
        ref: "r2://bucket/app.js",
        digest: "sha256:aaaaaaaa1111",
        createdAt: now,
      },
    ],
  };
}

function fakeEvidence() {
  const written: EvidenceRecordInput[] = [];
  const service = {
    async appendRecord(input: EvidenceRecordInput): Promise<EvidenceRecord> {
      written.push(input);
      return {
        ...input,
        id: "ev-1",
        recordedAt: new Date("2026-11-30T10:05:00.000Z"),
      };
    },
    async listRecords() {
      return [];
    },
  };
  return { written, service: service as unknown as EvidenceService };
}

function app(evidence: EvidenceService) {
  const routes = createReleaseRoutes(
    { getAnyOrg: async () => release() } as never,
    { list: async () => [] } as never,
    {} as never,
    { get: async () => null } as never,
    { prune: async () => ({ deleted: [] }) } as never,
    createReleaseGateService(evidence),
    {
      selectability: async () => ({ selectable: true }),
      verdict: async () => ({ status: "pass" }),
    },
  );
  const instance = new Hono();
  instance.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, PLATFORM_ORG);
    c.set(USER_ID_KEY, "operator-1");
    await next();
  });
  instance.route("/releases", routes);
  return instance;
}

const agent = {
  type: "agent" as const,
  agentId: "agent-1",
  agentSlug: "release-bot",
  onBehalfOf: "user-1",
  orgId: PLATFORM_ORG,
  permissions: [PERMISSIONS.RELEASES_PLATFORM_READ, PERMISSIONS.RELEASES_PLATFORM_WRITE],
};

beforeEach(() => {
  process.env.PLATFORM_ORG_ID = PLATFORM_ORG;
  vi.mocked(requireActorPermission).mockImplementation((async (_c: unknown, permission: string) =>
    agent.permissions.includes(permission)
      ? agent
      : new Response("Forbidden", { status: 403 })) as never);
});

describe("an agent may propose, not promote", () => {
  it("accepts an agent's preview through the real deny-unless split", async () => {
    const evidence = fakeEvidence();
    const instance = app(evidence.service);

    const preview = await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({ dryRun: true }),
    });

    expect(preview.status).toBe(200);
    expect(evidence.written).toHaveLength(0);
  });

  it("refuses an agent's recording even with platform_write (real denyUnless)", async () => {
    const evidence = fakeEvidence();
    const instance = app(evidence.service);

    const record = await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({}),
    });

    expect(record.status).toBe(403);
    expect(evidence.written).toHaveLength(0);
  });

  it("admits an agent to the read path (404 only because no decision exists)", async () => {
    const evidence = fakeEvidence();
    const instance = app(evidence.service);

    const read = await instance.request("/releases/rel-1/gate", { method: "GET" });
    expect(read.status).toBe(404);
  });
});
