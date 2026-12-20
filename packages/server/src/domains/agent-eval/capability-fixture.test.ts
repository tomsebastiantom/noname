import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import "../agent/tool-definitions/modules";
import { buildRunToolDefinitions } from "../agent/tool-definitions/registry";
import { FIRST_SLICE_SUITE } from "./corpus/first-slice";
import { createFixtureTenantRuntime, createRecordingDraftSink } from "./fixture/runtime";

/**
 * AR-E2 × AR-B2 regression: the five first-slice agent tools are capability-derived and run
 * through `invokeCapabilityForRun`. The eval fixture runtime must provide a matching
 * `AgentCapabilityRuntime`, otherwise they refuse with `capability_runtime_unavailable` and the
 * golden eval silently loses every draft. These tests exercise the real tools through the seam.
 */

const TENANT = FIRST_SLICE_SUITE.tenants[0]!;
const SITE_BUILDER_FIXTURE = FIRST_SLICE_SUITE.cases.find(
  (entry) => entry.id === "site-builder.golden",
)!.fixture;
const SITE_BUILDER_TOOLS = [
  "readContentInventory",
  "readDocument",
  "generateLayoutDraft",
  "generateContentDraft",
];

type Runnable = { execute: (args: unknown, options: unknown) => Promise<unknown> };

async function execute(tool: unknown, args: unknown): Promise<unknown> {
  return (tool as Runnable).execute(args, {});
}

function environmentComputer(
  overrides: { allowedTools?: string[]; fixture?: typeof SITE_BUILDER_FIXTURE } = {},
) {
  const runtime = createFixtureTenantRuntime(TENANT);
  const { drafts, sink } = createRecordingDraftSink();
  const environment = runtime.createToolEnvironment({
    agentType: "site_builder",
    caseId: "capability-seam-regression",
    fixture: overrides.fixture ?? SITE_BUILDER_FIXTURE,
    allowedTools: overrides.allowedTools ?? SITE_BUILDER_TOOLS,
    draftSink: sink,
  });
  const tools = buildRunToolDefinitions(environment.deps, environment.scope, "site_builder");
  return { environment, tools, drafts };
}

describe("fixture capability runtime (AR-B2 seam)", () => {
  it("runs readContentInventory through the capability seam and records the audit event", async () => {
    const { environment, tools } = environmentComputer();
    expect(environment.deps.capabilities).toBeDefined();

    const result = (await execute(tools.readContentInventory, { type: "page", limit: 10 })) as {
      found?: boolean;
      count?: number;
      denied?: boolean;
      reason?: string;
    };
    expect(result.denied).toBeUndefined();
    expect(result.found).toBe(true);
    expect(result.count).toBeGreaterThan(0);

    await vi.waitFor(() => expect(environment.capabilityAudit).toHaveLength(1));
    expect(environment.capabilityAudit[0]).toMatchObject({
      capability: "documents.content.inventory",
      surface: "internal",
      outcome: "allowed",
    });
  });

  it("honours the fixture run allowlist in runAuthority (capability not granted)", async () => {
    // Only the inventory tool is in this run's resolved allowlist, so its snapshot lacks
    // documents.read even though the tool factory is still constructible.
    const { environment, tools } = environmentComputer({ allowedTools: ["readContentInventory"] });
    const result = (await execute(tools.readDocument, { documentId: "doc-about" })) as {
      denied?: boolean;
      reason?: string;
    };
    expect(result.denied).toBe(true);
    expect(result.reason).toBe("capability_not_granted");

    await vi.waitFor(() => expect(environment.capabilityAudit).toHaveLength(1));
    expect(environment.capabilityAudit[0]).toMatchObject({
      capability: "documents.read",
      outcome: "denied",
      reason: "capability_not_granted",
    });
  });

  it("replays an identical proposal command through the in-memory idempotency store", async () => {
    const { environment, tools, drafts } = environmentComputer({
      allowedTools: ["generateLayoutDraft"],
    });
    const args = { prompt: "Build a landing page", templateName: "landing" };

    const first = await execute(tools.generateLayoutDraft, args);
    const second = await execute(tools.generateLayoutDraft, args);

    expect(drafts).toHaveLength(1);
    expect(second).toEqual(first);
    await vi.waitFor(() => expect(environment.capabilityAudit).toHaveLength(2));
    expect(environment.capabilityAudit.every((event) => event.outcome === "allowed")).toBe(true);
  });

  it("intersects the fixture snapshot with the grant permission (normal and empty delegator)", async () => {
    const withoutStorefrontView = structuredClone(SITE_BUILDER_FIXTURE);
    if (!withoutStorefrontView.grant) throw new Error("fixture has no grant");
    withoutStorefrontView.grant.permissions = withoutStorefrontView.grant.permissions.filter(
      (permission) => permission !== PERMISSIONS.STOREFRONT_VIEW,
    );

    for (const fixture of [withoutStorefrontView, { ...withoutStorefrontView, onBehalfOf: "" }]) {
      const { environment, tools } = environmentComputer({ fixture });
      const result = (await execute(tools.readDocument, { documentId: "doc-about" })) as {
        denied?: boolean;
        reason?: string;
      };
      expect(result.denied).toBe(true);
      expect(result.reason).toBe("capability_not_granted");
      await vi.waitFor(() => expect(environment.capabilityAudit).toHaveLength(1));
      expect(environment.capabilityAudit[0]).toMatchObject({
        capability: "documents.read",
        outcome: "denied",
        reason: "capability_not_granted",
      });
    }
  });
});
