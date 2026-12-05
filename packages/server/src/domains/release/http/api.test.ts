import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EvidenceRecord, EvidenceRecordInput, EvidenceService } from "../../evidence/ports";

vi.mock("../../../kernel/auth/http/guards", () => ({
  requireAuthenticatedUser: vi.fn(),
  requireActorPermission: vi.fn(),
  requirePermission: vi.fn(),
  requireHumanPermission: vi.fn(),
}));

// Permission-aware so the write/read split on the gate route is exercised, not mocked away.
const heldPermissions = vi.hoisted(() => ({ current: new Set<string>() }));

vi.mock("../../../kernel/auth/http/deny-unless", () => ({
  denyUnless: vi.fn(async (_c: unknown, permission: string) =>
    heldPermissions.current.has(permission)
      ? undefined
      : new Response("Forbidden", { status: 403 }),
  ),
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

import { requirePlatformOperator } from "../../auth/http/middleware";
import { createReleaseGateService } from "../gate-service";
import type { ReleaseDTO } from "../ports";
import { createReleaseRoutes } from "./api";

const PLATFORM_ORG = "platform-org";

function releaseFixture(input: {
  id: string;
  checksVersion?: string;
  artifacts: Array<{ kind: ReleaseDTO["artifacts"][number]["kind"]; digest: string }>;
}): ReleaseDTO {
  const now = new Date("2026-11-30T10:00:00.000Z");
  return {
    id: input.id,
    orgId: PLATFORM_ORG,
    platformVersion: "1.0.0",
    checksVersion: input.checksVersion ?? "c1",
    state: "ready",
    createdBy: "operator-1",
    createdAt: now,
    updatedAt: now,
    artifacts: input.artifacts.map((artifact, index) => ({
      id: `${input.id}-art-${index}`,
      releaseId: input.id,
      kind: artifact.kind,
      ref: `r2://bucket/${artifact.kind}`,
      digest: artifact.digest,
      createdAt: now,
    })),
  };
}

/** Records what the route wrote, so "the skip is in Evidence" is asserted rather than assumed. */
function fakeEvidence() {
  const records: EvidenceRecord[] = [];
  const service = {
    async appendRecord(input: EvidenceRecordInput): Promise<EvidenceRecord> {
      const record: EvidenceRecord = {
        ...input,
        id: `ev-${records.length + 1}`,
        recordedAt: new Date("2026-11-30T10:05:00.000Z"),
      };
      records.push(record);
      return record;
    },
    async listRecords(query: { type?: string; subjectId?: string; limit?: number }) {
      return records
        .filter((record) => !query.type || record.type === query.type)
        .filter((record) => !query.subjectId || record.subjectId === query.subjectId)
        .slice(-(query.limit ?? records.length))
        .reverse();
    },
  };
  return { records, service: service as unknown as EvidenceService };
}

function app(
  overrides: {
    releases?: ReleaseDTO[];
    activeReleaseId?: string | null;
    evidence?: EvidenceService;
    promote?: ReturnType<typeof vi.fn>;
  } = {},
) {
  const releases = new Map(
    (
      overrides.releases ?? [
        releaseFixture({
          id: "rel-1",
          artifacts: [{ kind: "client_bundle", digest: "sha256:aaaaaaaa1111" }],
        }),
      ]
    ).map((release) => [release.id, release] as const),
  );
  const promote = overrides.promote ?? vi.fn(async () => ({ releaseId: "rel-1" }));
  const evidence = overrides.evidence;
  const gate = createReleaseGateService(evidence);
  const routes = createReleaseRoutes(
    {
      getAnyOrg: async (id: string) => {
        const found = releases.get(id);
        if (!found) throw new Error(`unknown release ${id}`);
        return found;
      },
    } as never,
    {
      list: async () => [
        {
          id: "env-1",
          orgId: PLATFORM_ORG,
          name: "production",
          activeReleaseId:
            overrides.activeReleaseId === undefined ? "rel-0" : overrides.activeReleaseId,
          previousReleaseId: null,
          updatedBy: "operator-1",
          updatedAt: new Date("2026-11-30T09:00:00.000Z"),
        },
      ],
    } as never,
    {} as never,
    {
      get: async () => null,
      promote,
    } as never,
    {} as never,
    gate,
    {
      selectability: async () => ({ selectable: true }),
      verdict: async () => ({ status: "pass" }),
    },
  );
  const instance = new Hono();
  instance.route("/releases", routes);
  return { instance, promote, gate };
}

const approval = {
  userId: "operator-1",
  roles: ["platform_operator"],
  permissions: [PERMISSIONS.RELEASES_PLATFORM_READ, PERMISSIONS.RELEASES_PLATFORM_WRITE],
};

beforeEach(() => {
  process.env.PLATFORM_ORG_ID = PLATFORM_ORG;
  vi.mocked(requirePlatformOperator).mockResolvedValue(approval);
  heldPermissions.current = new Set([
    PERMISSIONS.RELEASES_READ,
    PERMISSIONS.RELEASES_WRITE,
    PERMISSIONS.RELEASES_PLATFORM_READ,
    PERMISSIONS.RELEASES_PLATFORM_WRITE,
  ]);
});

describe("wave rollout", () => {
  it("dry-run writes nothing", async () => {
    const { instance, promote } = app();
    const response = await instance.request("/releases/rel-1/rollout", {
      method: "POST",
      body: JSON.stringify({ orgIds: ["org-a"], dryRun: true }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { results: Array<{ status: string }> } };
    expect(body.data.results[0]?.status).toBe("eligible");
    expect(promote).not.toHaveBeenCalled();
  });

  it("writes the pointer for each eligible org", async () => {
    const { instance, promote } = app();
    const response = await instance.request("/releases/rel-1/rollout", {
      method: "POST",
      body: JSON.stringify({ orgIds: ["org-a", "org-b"], dryRun: false }),
    });

    expect(response.status).toBe(200);
    expect(promote).toHaveBeenCalledTimes(2);
    expect(promote).toHaveBeenCalledWith("org-a", "rel-1", "operator-1", {
      platformOrgId: PLATFORM_ORG,
      actorType: "service",
    });
    const body = (await response.json()) as {
      data: { summary: { promoted: number }; results: Array<{ status: string }> };
    };
    expect(body.data.summary.promoted).toBe(2);
  });

  it("continues after one org fails and reports it", async () => {
    const promote = vi
      .fn()
      .mockRejectedValueOnce(new Error("pointer write failed"))
      .mockResolvedValueOnce({ releaseId: "rel-1" });
    const { instance } = app({ promote });

    const response = await instance.request("/releases/rel-1/rollout", {
      method: "POST",
      body: JSON.stringify({ orgIds: ["org-a", "org-b"], dryRun: false }),
    });

    const body = (await response.json()) as {
      data: {
        summary: { promoted: number; failed: number };
        results: Array<{ orgId: string; status: string; error?: string }>;
      };
    };
    expect(body.data.summary).toMatchObject({ promoted: 1, failed: 1 });
    expect(body.data.results[0]).toMatchObject({
      orgId: "org-a",
      status: "failed",
      error: "pointer write failed",
    });
    expect(body.data.results[1]).toMatchObject({ orgId: "org-b", status: "promoted" });
  });
});

describe("release gate", () => {
  const control = releaseFixture({
    id: "rel-0",
    artifacts: [
      { kind: "client_bundle", digest: "sha256:aaaaaaaa1111" },
      { kind: "config", digest: "sha256:cccccccc2222" },
      { kind: "migration_set", digest: "sha256:dddddddd4444" },
    ],
  });
  const candidate = releaseFixture({
    id: "rel-1",
    artifacts: [
      { kind: "client_bundle", digest: "sha256:bbbbbbbb3333" },
      { kind: "config", digest: "sha256:cccccccc2222" },
      { kind: "migration_set", digest: "sha256:dddddddd4444" },
    ],
  });

  it("skips the unchanged gate, records why, and never reports the skip as pass", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({
      releases: [control, candidate],
      evidence: evidence.service,
    });

    const response = await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0" }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        decision: string;
        controlReleaseId: string | null;
        counts: { verified: number; unverified: number; skipped: number };
        gates: Array<{ gateKey: string; status: string; change: string; skipKey: string | null }>;
        skips: Array<{ gateKey: string; skipKey: string; reason: string }>;
        evidenceId: string | null;
      };
    };

    // One gate changed (the client bundle), one did not (the migration set) — the walk's own scenario.
    const render = body.data.gates.find((gate) => gate.gateKey === "render");
    const migration = body.data.gates.find((gate) => gate.gateKey === "migration");
    expect(render).toMatchObject({ status: "unverified", change: "changed" });
    expect(migration).toMatchObject({ status: "skipped", change: "unchanged" });
    expect(migration?.skipKey).toMatch(/^[0-9a-f]{64}@rel-1@c1$/);
    // Conformance is a precondition, not a diff: it never gets a skip key and is never counted as verified.
    const environment = body.data.gates.find((gate) => gate.gateKey === "environment");
    expect(environment).toMatchObject({ status: "unverified", skipKey: null });

    // A skip is counted as unverified, never as verified, and the decision is not a pass.
    expect(body.data.decision).toBe("unverified");
    expect(body.data.counts.verified).toBe(0);
    expect(body.data.counts.skipped).toBe(1);
    expect(body.data.skips.every((skip) => skip.skipKey && skip.reason)).toBe(true);
    expect(body.data.controlReleaseId).toBe("rel-0");

    // …and it is in Evidence with the key and the reason, not silent.
    expect(body.data.evidenceId).toBe("ev-1");
    expect(evidence.records).toHaveLength(1);
    expect(evidence.records[0]).toMatchObject({
      type: "platform.release.gate",
      subjectType: "platform.release",
      subjectId: "rel-1",
      source: "release.gate",
      data: { decision: "unverified", mode: "gate", controlReleaseId: "rel-0" },
    });
    const skips = evidence.records[0]?.data.skips as Array<{ gateKey: string; skipKey: string }>;
    expect(skips.some((skip) => skip.gateKey === "migration" && skip.skipKey.length > 0)).toBe(
      true,
    );
  });

  it("refuses the recording branch for a read-only operator but allows the dry run", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({ releases: [control, candidate], evidence: evidence.service });
    heldPermissions.current = new Set([PERMISSIONS.RELEASES_PLATFORM_READ]);

    const write = await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0" }),
    });
    expect(write.status).toBe(403);
    expect(evidence.records).toHaveLength(0);

    const dryRun = await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0", dryRun: true }),
    });
    expect(dryRun.status).toBe(200);
    expect(evidence.records).toHaveLength(0);
  });

  it("rejects a malformed body instead of defaulting into a decision", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({ releases: [control, candidate], evidence: evidence.service });

    const response = await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: "{not json",
    });

    expect(response.status).toBe(400);
    expect(evidence.records).toHaveLength(0);
  });

  it("writes nothing on a dry run", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({
      releases: [control, candidate],
      evidence: evidence.service,
    });

    const response = await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0", dryRun: true }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { dryRun: boolean; evidenceId: string | null };
    };
    expect(body.data.dryRun).toBe(true);
    expect(body.data.evidenceId).toBeNull();
    expect(evidence.records).toHaveLength(0);
  });

  it("reads the recorded decision back, skips included", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({
      releases: [control, candidate],
      evidence: evidence.service,
    });

    await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0" }),
    });

    const response = await instance.request("/releases/rel-1/gate", { method: "GET" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { decision: string; skips: Array<{ gateKey: string }>; evidenceId: string | null };
    };
    expect(body.data.decision).toBe("unverified");
    expect(body.data.skips.length).toBeGreaterThan(0);
    expect(body.data.evidenceId).toBe("ev-1");
  });

  it("is a 404 before any decision is recorded", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({ releases: [candidate], evidence: evidence.service });

    const response = await instance.request("/releases/rel-1/gate", { method: "GET" });
    expect(response.status).toBe(404);
  });

  it("refuses a release the platform does not own", async () => {
    const tenantRelease = { ...candidate, orgId: "tenant-1" };
    const evidence = fakeEvidence();
    const { instance } = app({ releases: [tenantRelease], evidence: evidence.service });

    const response = await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(409);
    expect(evidence.records).toHaveLength(0);
  });

  it("refuses a control that belongs to a tenant", async () => {
    const tenantControl = { ...control, orgId: "tenant-1" };
    const evidence = fakeEvidence();
    const { instance } = app({
      releases: [tenantControl, candidate],
      evidence: evidence.service,
    });

    const response = await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0" }),
    });
    expect(response.status).toBe(409);
    expect(evidence.records).toHaveLength(0);
  });

  it("compares against the active release when no control is named", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({
      releases: [control, candidate],
      activeReleaseId: "rel-0",
      evidence: evidence.service,
    });

    const response = await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({}),
    });

    const body = (await response.json()) as { data: { controlReleaseId: string | null } };
    expect(body.data.controlReleaseId).toBe("rel-0");
    expect(evidence.records[0]?.data.controlReleaseId).toBe("rel-0");
  });
});

describe("request bodies", () => {
  // Regression: an unreadable body used to fall back to `{}`, so the schema defaults ran — pruning with `keep: 3`
  // and activating `production` — on input the caller never sent.
  it("rejects malformed JSON on prune instead of defaulting keep", async () => {
    const { instance } = app();
    const response = await instance.request("/releases/prune", {
      method: "POST",
      body: "{not json",
    });
    expect(response.status).toBe(400);
  });

  it("rejects malformed JSON on activate instead of defaulting the environment", async () => {
    const { instance } = app();
    const response = await instance.request("/releases/rel-1/activate", {
      method: "POST",
      body: "{not json",
    });
    expect(response.status).toBe(400);
  });
});
