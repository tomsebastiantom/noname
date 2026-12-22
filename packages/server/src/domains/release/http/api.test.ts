import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EvidenceRecord, EvidenceRecordInput, EvidenceService } from "../../evidence/ports";

/**
 * Permission- and actor-aware auth doubles.
 *
 * `denyUnless` mirrors the real helper: permission first, then an agent is refused (it is the human-only path).
 * `requireActorPermission` is the agent-capable path the gate's read/preview branch uses. Mocking the *behaviour*
 * rather than always allowing is what lets the write/read split and §6.4's "an agent may propose" be tested.
 */
const authState = vi.hoisted(() => ({
  permissions: new Set<string>(),
  actorType: "user" as "user" | "agent",
}));

function forbidden(): Response {
  return new Response("Forbidden", { status: 403 });
}

vi.mock("../../../kernel/auth/http/guards", () => ({
  requireAuthenticatedUser: vi.fn(),
  requireActorPermission: vi.fn(async (_c: unknown, permission: string) =>
    authState.permissions.has(permission)
      ? { type: authState.actorType, permissions: [...authState.permissions] }
      : forbidden(),
  ),
  requirePermission: vi.fn(),
  requireHumanPermission: vi.fn(),
}));

vi.mock("../../../kernel/auth/http/deny-unless", () => ({
  denyUnless: vi.fn(async (_c: unknown, permission: string) => {
    if (!authState.permissions.has(permission)) return forbidden();
    // The real helper refuses an agent whatever the permission is.
    return authState.actorType === "agent" ? forbidden() : null;
  }),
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

import { ConflictError } from "../../../kernel/errors/domain-error";
import { handleDomainError } from "../../../kernel/errors/error-handler";
import { ORG_ID_KEY, USER_ID_KEY } from "../../../platform/org";
import { requirePlatformOperator } from "../../auth/http/middleware";
import { createReleaseGateService } from "../gate-service";
import type { CreateReleaseInput, ReleaseDTO } from "../ports";
import { createReleaseRoutes } from "./api";

const PLATFORM_ORG = "platform-org";

function releaseFixture(input: {
  id: string;
  checksVersion?: string;
  contractRelease?: boolean;
  artifacts: Array<{ kind: ReleaseDTO["artifacts"][number]["kind"]; digest: string }>;
}): ReleaseDTO {
  const now = new Date("2026-11-30T10:00:00.000Z");
  return {
    id: input.id,
    orgId: PLATFORM_ORG,
    platformVersion: "1.0.0",
    checksVersion: input.checksVersion ?? "c1",
    state: "ready",
    contractRelease: input.contractRelease ?? false,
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
    create?: ReturnType<typeof vi.fn>;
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
  const create =
    overrides.create ??
    vi.fn(async (_orgId: string, input: CreateReleaseInput) =>
      releaseFixture({
        id: "rel-new",
        contractRelease: input.contractRelease,
        artifacts: input.artifacts.map((artifact) => ({
          kind: artifact.kind,
          digest: artifact.digest,
        })),
      }),
    );
  const evidence = overrides.evidence;
  const gate = createReleaseGateService(evidence);
  const routes = createReleaseRoutes(
    {
      getAnyOrg: async (id: string) => {
        const found = releases.get(id);
        if (!found) throw new Error(`unknown release ${id}`);
        return found;
      },
      create,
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
      activate: async (orgId: string, releaseId: string, environment: string) => ({
        id: "env-1",
        orgId,
        name: environment,
        activeReleaseId: releaseId,
        previousReleaseId: null,
        updatedBy: "operator-1",
        updatedAt: new Date("2026-11-30T10:00:00.000Z"),
      }),
    } as never,
    {} as never,
    {
      get: async () => null,
      promote,
    } as never,
    { prune: async () => ({ deleted: [] }) } as never,
    gate,
    {
      selectability: async () => ({ selectable: true }),
      verdict: async () => ({ status: "pass" }),
    },
  );
  const instance = new Hono();
  // The identity the real `orgMiddleware` would put on the context; without it `getOrgId` is undefined and the
  // payload fails its own contract (500 instead of the route's answer).
  instance.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, PLATFORM_ORG);
    c.set(USER_ID_KEY, "operator-1");
    await next();
  });
  // The real app installs the domain-error handler; without it a thrown ConflictError becomes a test-only 500.
  instance.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
  instance.route("/releases", routes);
  return { instance, promote, gate, create };
}

const approval = {
  userId: "operator-1",
  roles: ["platform_operator"],
  permissions: [PERMISSIONS.RELEASES_PLATFORM_READ, PERMISSIONS.RELEASES_PLATFORM_WRITE],
};

beforeEach(() => {
  process.env.PLATFORM_ORG_ID = PLATFORM_ORG;
  vi.mocked(requirePlatformOperator).mockResolvedValue(approval);
  authState.permissions = new Set([
    PERMISSIONS.RELEASES_READ,
    PERMISSIONS.RELEASES_WRITE,
    PERMISSIONS.RELEASES_PLATFORM_READ,
    PERMISSIONS.RELEASES_PLATFORM_WRITE,
  ]);
  authState.actorType = "user";
});

describe("create release", () => {
  const artifacts = [
    {
      kind: "config",
      ref: "r2://bucket/config.json",
      digest: "sha256:cccccccc1111",
    },
  ];

  it("defaults contractRelease to false and passes the validated body to the service", async () => {
    const { instance, create } = app();
    const response = await instance.request("/releases", {
      method: "POST",
      body: JSON.stringify({ platformVersion: "1.0.0", checksVersion: "c1", artifacts }),
    });

    expect(response.status).toBe(201);
    expect(create).toHaveBeenCalledWith(
      PLATFORM_ORG,
      { platformVersion: "1.0.0", checksVersion: "c1", artifacts, contractRelease: false },
      "operator-1",
    );
    expect((await response.json()) as { data: { contractRelease: boolean } }).toMatchObject({
      data: { contractRelease: false },
    });
  });

  it("accepts and returns an explicitly marked contract release", async () => {
    const create = vi.fn(async (_orgId: string, input: CreateReleaseInput) =>
      releaseFixture({
        id: "rel-contract",
        contractRelease: input.contractRelease,
        artifacts: input.artifacts.map((artifact) => ({
          kind: artifact.kind,
          digest: artifact.digest,
        })),
      }),
    );
    const { instance } = app({ create });
    const response = await instance.request("/releases", {
      method: "POST",
      body: JSON.stringify({
        platformVersion: "1.0.0",
        checksVersion: "c1",
        artifacts,
        contractRelease: true,
      }),
    });

    expect(response.status).toBe(201);
    expect(create).toHaveBeenCalledWith(
      PLATFORM_ORG,
      { platformVersion: "1.0.0", checksVersion: "c1", artifacts, contractRelease: true },
      "operator-1",
    );
    expect((await response.json()) as { data: { contractRelease: boolean } }).toMatchObject({
      data: { contractRelease: true },
    });
  });

  it("rejects a non-boolean contractRelease before creating anything", async () => {
    const { instance, create } = app();
    const response = await instance.request("/releases", {
      method: "POST",
      body: JSON.stringify({
        platformVersion: "1.0.0",
        checksVersion: "c1",
        artifacts,
        contractRelease: "true",
      }),
    });

    expect(response.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });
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

  it("carries a gate refusal's blocked gates into the wave row", async () => {
    const promote = vi.fn().mockRejectedValueOnce(
      new ConflictError("Release rel-1 has a blocking gate decision", {
        releaseId: "rel-1",
        blockedBy: ["differential"],
        failingCheckIds: ["diff.render"],
      }),
    );
    const { instance } = app({ promote });

    const response = await instance.request("/releases/rel-1/rollout", {
      method: "POST",
      body: JSON.stringify({ orgIds: ["org-a"], dryRun: false }),
    });

    const body = (await response.json()) as {
      data: {
        results: Array<{
          orgId: string;
          status: string;
          error?: string;
          blockedBy?: string[];
          failingCheckIds?: string[];
        }>;
      };
    };
    expect(body.data.results[0]).toMatchObject({
      orgId: "org-a",
      status: "failed",
      blockedBy: ["differential"],
      failingCheckIds: ["diff.render"],
    });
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
    expect(environment).toMatchObject({
      status: "unverified",
      reason: "always_required",
      skipKey: null,
    });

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
    authState.permissions = new Set([PERMISSIONS.RELEASES_PLATFORM_READ]);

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

  it("lets an agent propose — preview and read — but not record", async () => {
    // §6.4: "an agent may propose; it may not promote". A preview is a proposal; recording a decision is an audited
    // write and stays on the human-only path.
    const evidence = fakeEvidence();
    const { instance } = app({ releases: [control, candidate], evidence: evidence.service });
    authState.actorType = "agent";

    const preview = await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0", dryRun: true }),
    });
    expect(preview.status).toBe(200);
    expect(evidence.records).toHaveLength(0);

    const record = await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0" }),
    });
    expect(record.status).toBe(403);
    expect(evidence.records).toHaveLength(0);

    // An agent with the read permission may read a recorded decision.
    authState.actorType = "user";
    await instance.request("/releases/rel-1/gate", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0" }),
    });
    authState.actorType = "agent";
    const read = await instance.request("/releases/rel-1/gate", { method: "GET" });
    expect(read.status).toBe(200);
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
  // Two different events used to collapse into one answer: unparseable JSON (a bug → 400) and an absent body (a
  // caller using the schema defaults → must still work).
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

  it("accepts a bodyless prune and applies the default keep", async () => {
    const { instance } = app();
    const response = await instance.request("/releases/prune", { method: "POST" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { deleted: string[] } };
    expect(body.data.deleted).toEqual([]);
  });

  it("accepts a bodyless activate and applies the production default", async () => {
    const { instance } = app();
    const response = await instance.request("/releases/rel-1/activate", { method: "POST" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { name: string; activeReleaseId: string } };
    expect(body.data.name).toBe("production");
    expect(body.data.activeReleaseId).toBe("rel-1");
  });

  it("accepts a whitespace-only body as absent", async () => {
    const { instance } = app();
    const response = await instance.request("/releases/rel-1/activate", {
      method: "POST",
      body: "   ",
    });
    expect(response.status).toBe(200);
  });
});

describe("release differential", () => {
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

  function diffSummary(classification: "identical" | "regression") {
    return {
      controlReleaseId: "rel-0",
      candidateReleaseId: "rel-1",
      checksVersion: "c1",
      allowlistVersion: null,
      allowlistExpiresAt: null,
      samples: [
        {
          tenantId: "tenant-1",
          route: "/",
          width: 1440,
          classification,
          differences:
            classification === "identical"
              ? []
              : [{ field: "title", control: "Old", candidate: "New" }],
        },
      ],
    };
  }

  it("records a differential run, returns the DiffSummary, and reads it back from the same record", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({ releases: [control, candidate], evidence: evidence.service });

    const response = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({
        controlReleaseId: "rel-0",
        diff: {
          controlReleaseId: "rel-0",
          candidateReleaseId: "rel-1",
          checksVersion: "c1",
          allowlistVersion: null,
          allowlistExpiresAt: null,
          samples: [
            {
              tenantId: "tenant-1",
              route: "/",
              width: 1440,
              classification: "regression",
              differences: [{ field: "title", control: "Old", candidate: "New" }],
            },
          ],
        },
      }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        decision: string;
        blockedBy: string[];
        differential: { diff: { counts: { regression: number } } } | null;
        gates: Array<{ gateKey: string; status: string; skipKey: string | null }>;
        evidenceId: string | null;
      };
    };

    expect(body.data.decision).toBe("block");
    expect(body.data.blockedBy).toEqual(["differential"]);
    expect(body.data.differential?.diff.counts.regression).toBe(1);
    expect(body.data.gates.find((gate) => gate.gateKey === "differential")).toMatchObject({
      status: "fail",
    });
    // The unchanged gates are still skips, and the differential run did not turn one into a pass.
    expect(body.data.gates.find((gate) => gate.gateKey === "migration")).toMatchObject({
      status: "skipped",
      skipKey: expect.stringMatching(/@rel-1@c1$/),
    });
    expect(body.data.evidenceId).toBe("ev-1");

    // One record, mode `differential`, carrying the evidence beside the decision.
    expect(evidence.records).toHaveLength(1);
    expect(evidence.records[0]).toMatchObject({
      type: "platform.release.gate",
      subjectId: "rel-1",
      data: {
        mode: "differential",
        decision: "block",
        differential: { diff: { counts: { regression: 1 } } },
      },
    });

    const read = await instance.request("/releases/rel-1/differential", { method: "GET" });
    expect(read.status).toBe(200);
    const readBody = (await read.json()) as {
      data: { decision: string; differential: { diff: { counts: { regression: number } } } | null };
    };
    expect(readBody.data.decision).toBe("block");
    expect(readBody.data.differential?.diff.counts.regression).toBe(1);
  });

  it("cannot be handed a verdict: an identical diff alone leaves the decision unverified", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({ releases: [control, candidate], evidence: evidence.service });

    const response = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0", diff: diffSummary("identical") }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        decision: string;
        counts: { verified: number };
        gates: Array<{ gateKey: string; status: string }>;
      };
    };
    // The unchanged gates are skipped, the changed render/catalog gates have no evidence, and a one-sample diff is
    // below the minimum coverage - so nothing is verified and the decision is not a pass.
    expect(body.data.decision).toBe("unverified");
    expect(body.data.counts.verified).toBe(0);
    expect(body.data.gates.find((gate) => gate.gateKey === "differential")?.status).toBe(
      "unverified",
    );
  });

  it("refuses the recording branch for a read-only operator but lets it plan, and an agent may propose", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({ releases: [control, candidate], evidence: evidence.service });
    authState.permissions = new Set([PERMISSIONS.RELEASES_PLATFORM_READ]);

    const write = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0", diff: diffSummary("identical") }),
    });
    expect(write.status).toBe(403);
    expect(evidence.records).toHaveLength(0);

    const dryRun = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({
        controlReleaseId: "rel-0",
        dryRun: true,
        diff: diffSummary("identical"),
      }),
    });
    expect(dryRun.status).toBe(200);
    expect(evidence.records).toHaveLength(0);

    authState.actorType = "agent";
    const agentRead = await instance.request("/releases/rel-1/differential", { method: "GET" });
    expect(agentRead.status).toBe(404);
    const agentRecord = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0", diff: diffSummary("identical") }),
    });
    expect(agentRecord.status).toBe(403);
    expect(evidence.records).toHaveLength(0);
  });

  it("rejects an empty diff instead of treating it as a comparison", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({ releases: [control, candidate], evidence: evidence.service });

    const empty = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0", diff: diffSummary("identical") }),
    });
    expect(empty.status).toBe(200);

    const bad = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({
        controlReleaseId: "rel-0",
        diff: {
          controlReleaseId: "rel-0",
          candidateReleaseId: "rel-1",
          checksVersion: "c1",
          allowlistVersion: null,
          allowlistExpiresAt: null,
          samples: [],
        },
      }),
    });
    expect(bad.status).toBe(400);
    expect(evidence.records).toHaveLength(1);
  });

  it("refuses a tenant-owned release or control, and is 404 before a decision exists", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({
      releases: [{ ...candidate, orgId: "tenant-1" }],
      evidence: evidence.service,
    });

    const owned = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0" }),
    });
    expect(owned.status).toBe(409);

    const read = await instance.request("/releases/rel-1/differential", { method: "GET" });
    expect(read.status).toBe(409);

    const platform = app({ releases: [control, candidate], evidence: evidence.service });
    const none = await platform.instance.request("/releases/rel-1/differential", {
      method: "GET",
    });
    expect(none.status).toBe(404);
    expect(evidence.records).toHaveLength(0);
  });

  it("refuses a control that belongs to a tenant", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({
      releases: [{ ...control, orgId: "tenant-1" }, candidate],
      evidence: evidence.service,
    });

    const response = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0" }),
    });
    expect(response.status).toBe(409);
    expect(evidence.records).toHaveLength(0);
  });

  it("rejects a diff that names another release before anything is written", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({ releases: [control, candidate], evidence: evidence.service });

    const mismatch = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({
        controlReleaseId: "rel-0",
        diff: { ...diffSummary("identical"), candidateReleaseId: "rel-9" },
      }),
    });
    expect(mismatch.status).toBe(400);
    // Evidence is append-only: a row the reader would refuse must not be created by a 400 request.
    expect(evidence.records).toHaveLength(0);

    const selfDiff = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-1" }),
    });
    expect(selfDiff.status).toBe(409);
    expect(evidence.records).toHaveLength(0);
  });

  it("records and reads an acknowledgement for an unverified decision", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({ releases: [control, candidate], evidence: evidence.service });

    // A bundle-only run with no evidence is unverified (skips and unrun gates).
    const record = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({ controlReleaseId: "rel-0" }),
    });
    expect(record.status).toBe(200);
    const recorded = (await record.json()) as { data: { evidenceId: string } };

    const acknowledgement = await instance.request("/releases/rel-1/gate/acknowledge", {
      method: "POST",
      body: JSON.stringify({
        evidenceId: recorded.data.evidenceId,
        reason: "reviewed the skipped gates",
      }),
    });
    expect(acknowledgement.status).toBe(200);
    const body = (await acknowledgement.json()) as {
      data: { releaseId: string; evidenceId: string; reason: string; actor: string };
    };
    expect(body.data).toMatchObject({
      releaseId: "rel-1",
      evidenceId: recorded.data.evidenceId,
      reason: "reviewed the skipped gates",
      actor: "operator-1",
    });
  });

  it("refuses to acknowledge a block, a missing decision, or a read-only caller", async () => {
    const evidence = fakeEvidence();
    const { instance } = app({ releases: [control, candidate], evidence: evidence.service });

    const missing = await instance.request("/releases/rel-1/gate/acknowledge", {
      method: "POST",
      body: JSON.stringify({ evidenceId: "ev-1", reason: "none" }),
    });
    expect(missing.status).toBe(409);

    const record = await instance.request("/releases/rel-1/differential", {
      method: "POST",
      body: JSON.stringify({
        controlReleaseId: "rel-0",
        diff: { ...diffSummary("regression") },
      }),
    });
    const recorded = (await record.json()) as { data: { evidenceId: string } };
    const block = await instance.request("/releases/rel-1/gate/acknowledge", {
      method: "POST",
      body: JSON.stringify({ evidenceId: recorded.data.evidenceId, reason: "please" }),
    });
    expect(block.status).toBe(409);

    authState.permissions = new Set([PERMISSIONS.RELEASES_PLATFORM_READ]);
    const readOnly = await instance.request("/releases/rel-1/gate/acknowledge", {
      method: "POST",
      body: JSON.stringify({ evidenceId: recorded.data.evidenceId, reason: "please" }),
    });
    expect(readOnly.status).toBe(403);
  });
});
