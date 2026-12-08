import fs from "node:fs";
import { workflowRouteTable } from "@noname/contracts/workflows";
import {
  buildWorkflowSdkSource,
  normalizeWorkflowSdkSource,
} from "@noname/contracts/workflows-sdk/generate";
import { describe, expect, it } from "vitest";
import { workflowCapabilities } from "./capabilities";

/**
 * The generated client and its two sources cannot diverge (A3 §2).
 *
 * The acceptance criterion is "a test that fails when the manifest and the SDK diverge", so this file does the
 * comparison the only honest way: it **regenerates** the module from the live sources and compares it with the
 * committed file. A route added to `workflowRouteTable`, a step added to the manifest, a renamed driver or a new
 * limit all change the generated text, so all of them fail here until `pnpm generate:workflow-sdk` is run and the
 * result committed.
 *
 * It lives in the **server** package because the manifest does: `@noname/contracts` cannot import
 * `domains/workflows/capabilities.ts`. The generator itself is a pure function in the contracts package, so this
 * test needs no filesystem write and no build step.
 */

const GENERATED_PATH = new URL(
  "../../../../../packages/contracts/src/workflows-sdk/generated.ts",
  import.meta.url,
);

function committedGenerated(): string {
  return fs.readFileSync(GENERATED_PATH, "utf8").replace(/\r\n/g, "\n");
}

function regenerated(): string {
  return buildWorkflowSdkSource({
    manifest: workflowCapabilities(),
    routeTable: workflowRouteTable,
  });
}

describe("workflow SDK drift", () => {
  it("the committed SDK is byte-for-byte what the generator produces", () => {
    // Bytes, not semantics: generation is deterministic and emits the formatter's own output, so any difference —
    // including whitespace — means a source changed or the file was hand-edited, and both need
    // `pnpm generate:workflow-sdk`. A whitespace-only difference is reported as that, so the failure message does not
    // mislead about which kind of drift it is.
    const committed = committedGenerated();
    const expected = regenerated();
    const whitespaceOnly =
      normalizeWorkflowSdkSource(committed) === normalizeWorkflowSdkSource(expected);
    expect(
      committed,
      whitespaceOnly
        ? "generated.ts differs only in whitespace: regenerate and commit the formatter's output"
        : "generated.ts is stale: run `pnpm generate:workflow-sdk` and commit the result",
    ).toBe(expected);
  });

  it("every route in the table is an operation in the SDK, with the same method and path", async () => {
    const { SDK_OPERATIONS } = await import("@noname/contracts/workflows-sdk");
    const operations = SDK_OPERATIONS as Record<
      string,
      { method: string; path: string; auth: string }
    >;

    expect(Object.keys(operations).sort()).toEqual(Object.keys(workflowRouteTable).sort());
    for (const [operation, route] of Object.entries(workflowRouteTable)) {
      expect(operations[operation]?.method, `${operation} method`).toBe(route.method);
      expect(operations[operation]?.path, `${operation} path`).toBe(route.path);
      expect(operations[operation]?.auth, `${operation} auth`).toBe(route.auth);
    }
  });

  it("the step vocabulary, drivers, modifiers and limits are the manifest's", async () => {
    const sdk = await import("@noname/contracts/workflows-sdk");
    const manifest = workflowCapabilities();

    expect(sdk.SDK_CAPABILITIES_VERSION).toBe(manifest.version);
    expect([...sdk.SDK_STEP_TYPES]).toEqual(manifest.steps.map((step) => step.type));
    for (const step of manifest.steps) {
      expect(sdk.SDK_STEP_TRAITS[step.type as keyof typeof sdk.SDK_STEP_TRAITS]).toEqual({
        blocking: step.blocking,
        allowsNext: step.allowsNext ?? true,
      });
    }
    expect([...sdk.SDK_DRIVERS]).toEqual(manifest.drivers.map((driver) => driver.id));
    expect([...sdk.SDK_MODIFIERS]).toEqual(manifest.modifiers.map((modifier) => modifier.name));
    expect([...sdk.SDK_NOT_YET_FEATURES]).toEqual(manifest.notYet.map((entry) => entry.feature));
    expect(sdk.SDK_LIMITS).toEqual(manifest.limits);
  });

  it("detects a divergence in either source (the comparison is not vacuous)", () => {
    const manifest = workflowCapabilities();
    const baseline = normalizeWorkflowSdkSource(regenerated());

    // A new step in the manifest: the SDK must change.
    const withStep = normalizeWorkflowSdkSource(
      buildWorkflowSdkSource({
        manifest: {
          ...manifest,
          steps: [
            ...manifest.steps,
            {
              type: "approve",
              summary: "not real",
              blocking: true,
              allowsNext: true,
              parameters: {},
            },
          ],
        },
        routeTable: workflowRouteTable,
      }),
    );
    expect(withStep).not.toBe(baseline);

    // A new route in the table: the SDK must change.
    const tableWithExtraRoute = {
      ...workflowRouteTable,
      runLog: {
        method: "GET",
        path: "/api/workflows/runs/:id/log",
        auth: "either",
        response: workflowRouteTable.run.response,
      },
    } as typeof workflowRouteTable;
    const withRoute = normalizeWorkflowSdkSource(
      buildWorkflowSdkSource({ manifest, routeTable: tableWithExtraRoute }),
    );
    expect(withRoute).not.toBe(baseline);

    // A changed limit or version alone is a divergence too: the SDK publishes them to clients.
    const withLimit = normalizeWorkflowSdkSource(
      buildWorkflowSdkSource({
        manifest: { ...manifest, limits: { ...manifest.limits, maxSteps: 99 } },
        routeTable: workflowRouteTable,
      }),
    );
    expect(withLimit).not.toBe(baseline);
  });
});
