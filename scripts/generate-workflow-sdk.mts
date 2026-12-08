import fs from "node:fs";
import path from "node:path";
import { workflowRouteTable } from "../packages/contracts/src/workflows.ts";
import { buildWorkflowSdkSource } from "../packages/contracts/src/workflows-sdk/generate.ts";
import { workflowCapabilities } from "../packages/server/src/domains/workflows/capabilities.ts";

/**
 * `pnpm generate:workflow-sdk` — write the typed workflow client from its two sources.
 *
 *   pnpm generate:workflow-sdk           rewrite packages/contracts/src/workflows-sdk/generated.ts
 *   pnpm generate:workflow-sdk --check   exit 1 when the committed file is stale (a CI-friendly gate)
 *
 * This script is the only place that touches the filesystem: the generator itself
 * (`packages/contracts/src/workflows-sdk/generate.ts`) is a pure function, so the drift test can regenerate the
 * module in memory and compare it with the committed one without writing anything.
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

if (process.argv.includes("--check")) {
  // **Byte-exact.** The generator emits the formatter's own output and is deterministic, so "regenerate" is the whole
  // check: a whitespace difference means the file was reformatted or hand-edited, and that is exactly the drift this
  // gate exists for. Normalisation is used only to describe the difference in the message, never to accept it.
  const current = (fs.existsSync(TARGET) ? fs.readFileSync(TARGET, "utf8") : "").replace(
    /\r\n/g,
    "\n",
  );
  const expected = source.replace(/\r\n/g, "\n");
  if (current !== expected) {
    const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
    const why =
      normalize(current) === normalize(expected)
        ? "the content matches but the bytes do not (whitespace/formatting differs: regenerate and commit)"
        : "the content differs: the route table or the capability manifest changed without the generated client";
    console.error(
      `${TARGET} is stale — run \`pnpm generate:workflow-sdk\` and commit the result. Cause: ${why}.`,
    );
    process.exitCode = 1;
  } else {
    console.log(`${TARGET} is up to date (byte-exact)`);
  }
} else {
  fs.mkdirSync(path.dirname(TARGET), { recursive: true });
  fs.writeFileSync(TARGET, source);
  console.log(`wrote ${TARGET} (${source.split("\n").length} lines)`);
}
