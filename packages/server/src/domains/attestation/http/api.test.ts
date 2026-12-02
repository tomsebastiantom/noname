import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../kernel/auth/http/deny-unless", () => ({
  denyUnless: vi.fn(async () => undefined),
}));

import { orgMiddleware } from "../../../platform/org";
import { canonicalizeJson } from "../canonical";
import type { ReleaseAttestationRecord, ReleaseAttestationService } from "../ports";
import { buildApprovalStatement, buildBuildStatement, statementDigest } from "../statement";
import { createAttestationRoutes } from "./api";

const RELEASE = "11111111-1111-4111-8111-111111111111";
const ORG = "org-a";

function record(
  overrides: Partial<ReleaseAttestationRecord> &
    Pick<ReleaseAttestationRecord, "sequence" | "kind">,
): ReleaseAttestationRecord {
  const payload =
    overrides.kind === "build"
      ? buildBuildStatement({
          orgId: ORG,
          releaseId: RELEASE,
          sequence: overrides.sequence,
          platformVersion: "1.4.0",
          checksVersion: "2026-11-14",
          artifacts: [
            { kind: "client_bundle", ref: "r2://b.tar.gz", digest: "sha256:9f2c00" },
            { kind: "config", ref: "r2://c.json", digest: "e8a100" },
          ],
          createdBy: "user:alice",
          createdAt: "2026-11-20T18:04:11.000Z",
          previousDigest: null,
        })
      : buildApprovalStatement({
          orgId: ORG,
          releaseId: RELEASE,
          sequence: overrides.sequence,
          buildDigest: "b".repeat(64),
          verdict: { status: "pass" },
          actorId: "user:carol",
          approvedAt: "2026-11-20T18:30:00.000Z",
          target: { kind: "tenant", name: ORG },
          previousDigest: "a".repeat(64),
        });

  return {
    id: `att-${overrides.sequence}`,
    orgId: ORG,
    releaseId: RELEASE,
    kind: overrides.kind,
    sequence: overrides.sequence,
    payload,
    payloadDigest: statementDigest(overrides.kind, payload),
    previousDigest: overrides.kind === "build" ? null : "a".repeat(64),
    subjectOfDigest: overrides.kind === "build" ? null : "b".repeat(64),
    verdictStatus: overrides.kind === "build" ? null : "pass",
    verdictRunId: null,
    checksVersion: "2026-11-14",
    actorId: overrides.kind === "build" ? "user:alice" : "user:carol",
    signature: null,
    signingKeyId: null,
    signingPublicKey: null,
    createdAt: new Date("2026-11-20T18:04:11.000Z"),
    ...overrides,
  };
}

function app(records: ReleaseAttestationRecord[]) {
  const service = {
    list: async (orgId: string, releaseId: string) =>
      orgId === ORG && releaseId === RELEASE ? records : [],
  } as unknown as ReleaseAttestationService;

  const instance = new Hono();
  instance.use("*", orgMiddleware);
  // The production app maps DomainError.httpStatus; mirror that here so a 404 assertion means what it says.
  instance.onError((err, c) => {
    const status = (err as { httpStatus?: number }).httpStatus ?? 500;
    return c.json({ error: err.message }, status as never);
  });
  instance.route("/releases", createAttestationRoutes(service));
  return instance;
}

beforeEach(() => {
  delete process.env.WORKER_SERVER_SECRET;
});

describe("GET /releases/:id/record", () => {
  it("returns a JSONL bundle: one envelope per attestation, then metadata", async () => {
    const response = await app([
      record({ sequence: 1, kind: "build" }),
      record({ sequence: 2, kind: "approval" }),
    ]).request(`/releases/${RELEASE}/record`, { headers: { "x-org-id": ORG } });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/jsonl");

    const lines = (await response.text()).trimEnd().split("\n");
    expect(lines).toHaveLength(3);

    const first = JSON.parse(lines[0]) as {
      payloadType: string;
      payload: string;
      signatures: unknown[];
    };
    expect(first.payloadType).toBe("application/vnd.in-toto+json");
    expect(first.signatures).toEqual([]);

    // The payload is canonical bytes, so a verifier can re-derive the digest without re-serialising.
    const decoded = Buffer.from(first.payload, "base64").toString("utf8");
    const statement = JSON.parse(decoded) as Record<string, unknown>;
    expect(decoded).toBe(canonicalizeJson(statement));
    expect(statementDigest("build", statement)).toBe(
      record({ sequence: 1, kind: "build" }).payloadDigest as string,
    );
  });

  it("orders envelopes by sequence regardless of storage order", async () => {
    const response = await app([
      record({ sequence: 2, kind: "approval" }),
      record({ sequence: 1, kind: "build" }),
    ]).request(`/releases/${RELEASE}/record`, { headers: { "x-org-id": ORG } });

    const lines = (await response.text()).trimEnd().split("\n");
    const first = JSON.parse(lines[0]) as { payload: string };
    const statement = JSON.parse(Buffer.from(first.payload, "base64").toString("utf8")) as {
      predicate: { sequence: number };
    };
    expect(statement.predicate.sequence).toBe(1);
  });

  it("reports the chain head in the metadata line, marked as unsigned", async () => {
    const build = record({ sequence: 1, kind: "build" });
    const approval = record({ sequence: 2, kind: "approval" });

    const response = await app([build, approval]).request(`/releases/${RELEASE}/record`, {
      headers: { "x-org-id": ORG },
    });

    const lines = (await response.text()).trimEnd().split("\n");
    const meta = JSON.parse(lines[2]) as Record<string, unknown>;
    expect(meta).toMatchObject({
      releaseId: RELEASE,
      attestations: 2,
      firstSequence: 1,
      lastSequence: 2,
      head: approval.payloadDigest,
      signed: false,
    });
    expect(String(meta.note)).toContain("not covered");
  });

  it("emits signatures and a self-asserted key set when the records are signed", async () => {
    const signed = {
      signature: "c2ln",
      signingKeyId: "ed25519:k1",
      signingPublicKey: "cGs=",
    };

    const response = await app([
      record({ sequence: 1, kind: "build", ...signed }),
      record({ sequence: 2, kind: "approval", ...signed }),
    ]).request(`/releases/${RELEASE}/record`, { headers: { "x-org-id": ORG } });

    const lines = (await response.text()).trimEnd().split("\n");
    expect(lines).toHaveLength(4); // two envelopes + key set + metadata

    const envelope = JSON.parse(lines[0]) as { signatures: Array<{ keyid: string; sig: string }> };
    expect(envelope.signatures).toEqual([{ keyid: "ed25519:k1", sig: "c2ln" }]);

    const keySet = JSON.parse(lines[2]) as { keySet: Array<{ keyId: string; publicKey: string }> };
    expect(keySet.keySet).toEqual([{ keyId: "ed25519:k1", publicKey: "cGs=" }]);

    const meta = JSON.parse(lines[3]) as { signed: boolean };
    expect(meta.signed).toBe(true);
  });

  it("404s when the org has no record for that release", async () => {
    const response = await app([record({ sequence: 1, kind: "build" })]).request(
      `/releases/${RELEASE}/record`,
      { headers: { "x-org-id": "org-other" } },
    );
    expect(response.status).toBe(404);
  });
});
