import fs from "node:fs";
import path from "node:path";
import { workflowRouteTable } from "../packages/contracts/src/workflows.ts";
import { buildWorkflowSdkSource } from "../packages/contracts/src/workflows-sdk/generate.ts";
import { workflowCapabilities } from "../packages/server/src/domains/workflows/capabilities.ts";

/**
 * `pnpm generate:workflow-sdk` — write the typed workflow client from its two sources.
 *
 * This script is the only place that touches the filesystem: the generator itself
 * (`packages/contracts/src/workflows-sdk/generate.ts`) is a pure function, so the drift test can regenerate the
 * module in memory and compare it with the committed one without writing anything. Freshness is enforced by
 * `packages/server/src/domains/workflows/sdk-drift.test.ts`; there is no second `--check` path here.
 *
 * The manifest is imported from the server because that is where the step grammar lives. It is a **build-time**
 * dependency only — the published client imports `@noname/contracts` and nothing else, so an external caller does
 * not depend on the server package.
 */

const TARGET = path.join("packages", "contracts", "src", "workflows-sdk", "generated.ts");

const source = buildWorkflowSdkSource({
  manifest: workflowCapabilities(),
  routeTable: workflowRouteTable,
});

if (process.argv.length > 2) {
  console.error(
    "usage: pnpm generate:workflow-sdk (no options; freshness is checked by the sdk-drift test)",
  );
  process.exit(2);
}

fs.mkdirSync(path.dirname(TARGET), { recursive: true });
fs.writeFileSync(TARGET, source);
console.log(`wrote ${TARGET} (${source.split("\n").length} lines)`);
