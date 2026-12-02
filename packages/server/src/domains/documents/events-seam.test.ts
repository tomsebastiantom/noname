import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
      continue;
    }
    if (path.endsWith(".ts") && !path.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

describe("documents events seam", () => {
  it("no module publishes to the event bus directly — the seam is the only way out", () => {
    // publish-document-event.ts is the seam itself; everything else in the domain must go through it.
    const offenders = sourceFiles("packages/server/src/domains/documents")
      .filter((file) => !file.endsWith(join("documents", "publish-document-event.ts")))
      .filter((file) => readFileSync(file, "utf8").includes("eventBus.publish("));
    expect(offenders).toEqual([]);
  });

  it("the seam states that it is not durable yet", () => {
    // A comment claiming durability the code does not have is the defect this pack exists to catch, so the absence of durability is asserted, not assumed.
    const seam = readFileSync(
      "packages/server/src/domains/documents/publish-document-event.ts",
      "utf8",
    );
    expect(seam).toContain("not durable yet");
    expect(seam).toContain("void eventBus.publish");
    expect(seam).toContain("export function publishDocumentEvent(");
  });
});
