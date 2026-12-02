import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `SRV-C-05` swallow half, step 0: freeze the catches that report nothing.
 *
 * A `catch { … }` whose body neither logs, counts a failure, nor rethrows turns a real failure into silence — the row's exact complaint. A mechanical
 * rewrite was attempted and abandoned (a `}` inside a template string ended a body early and corrupted three files), so the honest first step is to
 * measure the number and pin it: **103**, with the per-domain split in the failure message so the next slice has a target list.
 *
 * The ceiling may only shrink. Each converted site must lower it in the same commit.
 */
// This file sits in platform/, so the scan root is one level up.
const SERVER_SRC = path.resolve(__dirname, "..");
const CEILING = 24;
const REPORTS = /logRaw|logger\.|console\.|noteSwallowed|metrics\.|\.inc\(|throw /;

function files(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files(full, out);
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

/** Brace-walk from each `catch {`, so a body containing blocks is measured correctly too. */
function silentCatches(text: string): number {
  let count = 0;
  for (let i = text.indexOf("catch {"); i !== -1; i = text.indexOf("catch {", i + 1)) {
    // Skip prose: a comment that mentions `catch {` describes a defect, it is not one.
    const lineStart = text.lastIndexOf("\n", i) + 1;
    if (
      text.slice(lineStart, i).includes("//") ||
      text.slice(lineStart, i).trimStart().startsWith("*")
    )
      continue;
    const open = text.indexOf("{", i + 6);
    let depth = 0;
    let end = -1;
    for (let j = open; j < text.length; j += 1) {
      if (text[j] === "{") depth += 1;
      else if (text[j] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end === -1) continue;
    if (!REPORTS.test(text.slice(open + 1, end))) count += 1;
  }
  return count;
}

describe("silent catches", () => {
  it("do not grow", () => {
    const perDomain = new Map<string, number>();
    let total = 0;
    for (const file of files(SERVER_SRC)) {
      const count = silentCatches(fs.readFileSync(file, "utf8"));
      if (count === 0) continue;
      total += count;
      const parts = path.relative(SERVER_SRC, file).split(path.sep);
      const index = parts.indexOf("domains");
      const domain = index >= 0 && parts[index + 1] ? parts[index + 1] : "root";
      perDomain.set(domain, (perDomain.get(domain) ?? 0) + count);
    }
    const detail = [...perDomain]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([domain, count]) => `${domain}=${count}`)
      .join(", ");

    expect(`${total} (largest: ${detail})`).toBe(`${CEILING} (largest: ${detail})`);
  });
});
