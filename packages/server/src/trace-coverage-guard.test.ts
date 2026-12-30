import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * SRV-C-09: traces stopped at every async boundary except two, because trace carriers were injected by hand at two
 * queue producers out of thirteen. This scanner walks domain/composition sources and requires every queue
 * `add`/`addBulk` call to carry a carrier in that call's own balanced argument text. It catches dynamic
 * job names (`queue.add(task.type, ...)`), forwarding wrappers and adds whose carrier was paired from a
 * neighbouring call by the old per-file count.
 */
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

function matchingParen(source: string, open: number): number {
  let depth = 0;
  let quote = "";
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === "\\") {
        index += 1;
      } else if (char === quote) {
        quote = "";
      }
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** Top-level argument count inside a call's balanced parentheses. */
function argumentCount(callText: string): number {
  const open = callText.indexOf("(");
  const close = callText.lastIndexOf(")");
  if (open === -1 || close === -1 || close <= open + 1) return 0;
  let depth = 0;
  let quote = "";
  let count = 1;
  for (let index = open + 1; index < close; index += 1) {
    const char = callText[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(" || char === "[" || char === "{") depth += 1;
    else if (char === ")" || char === "]" || char === "}") depth -= 1;
    else if (char === "," && depth === 0) count += 1;
  }
  return count;
}

type QueueCall = {
  method: "add" | "addBulk";
  line: number;
  receiver: string;
  text: string;
};

function queueCalls(source: string): QueueCall[] {
  const calls: QueueCall[] = [];
  const pattern = /\.(add|addBulk)\(/g;
  for (const match of source.matchAll(pattern)) {
    const method = match[1] as "add" | "addBulk";
    const dot = match.index ?? 0;
    const open = dot + match[0].length - 1;
    const prefix = source.slice(Math.max(0, dot - 80), dot).replace(/\s+/g, " ");
    if (!/queue\s*(?:\([^()]*\))?$/i.test(prefix.trim()) && !/queue/i.test(prefix.slice(-40))) {
      continue;
    }
    const close = matchingParen(source, open);
    if (close === -1) continue;
    const text = source.slice(dot, close + 1);
    // Set/Map add takes one argument; every queue add takes at least a name and job data.
    if (method === "add" && argumentCount(text) < 2) continue;
    calls.push({
      method,
      line: source.slice(0, dot).split("\n").length,
      receiver: prefix.trim().slice(-60),
      text,
    });
  }
  return calls;
}

describe("every queue producer carries the trace context", () => {
  it("scans each balanced call, so a dynamic name or wrapper cannot borrow the next call's carrier", () => {
    const source = [
      "async function enqueue(queue, name, data) {",
      "  await queue.add(name, data);",
      '  await queue.add("ingest", { ...data, ...injectTraceCarrier() });',
      "  const port = { add: (n, d) => queue.add(n, d) };",
      "}",
    ].join("\n");
    const calls = queueCalls(source);
    expect(calls).toHaveLength(3);
    expect(calls.filter((call) => !/\binjectTraceCarrier\s*\(\s*\)/.test(call.text))).toHaveLength(
      2,
    );
  });

  it("injects the carrier inside each add and addBulk call, including dynamic names and wrappers", () => {
    const offenders: string[] = [];
    const roots = ["packages/server/src/domains", "packages/server/src/composition"];

    for (const root of roots) {
      for (const file of sourceFiles(root)) {
        const source = readFileSync(file, "utf8");
        for (const call of queueCalls(source)) {
          if (!/\binjectTraceCarrier\s*\(\s*\)/.test(call.text)) {
            offenders.push(
              `${file}:${call.line} .${call.method} via ${call.receiver} has no injectTraceCarrier()`,
            );
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it("creates every BullMQ worker through the traced factory", () => {
    const offenders: string[] = [];
    const roots = ["packages/server/src/domains", "packages/server/src/composition"];
    for (const root of roots) {
      for (const file of sourceFiles(root)) {
        const source = readFileSync(file, "utf8");
        if (/new Worker</.test(source) || /registerBullmqWorker\(/.test(source)) {
          offenders.push(file);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
