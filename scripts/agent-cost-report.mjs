#!/usr/bin/env node
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import zlib from "node:zlib";

/**
 * `agent-cost-report` — where the model bill actually goes.
 *
 * Reads this workspace's DSH session logs and folds the per-call `usage` records into
 * prompt/cache/output totals, a per-context-size cost table, and the first-call cache
 * behaviour of each session. Read-only: it never writes a session or a projection.
 *
 * Background: docs/2026-12-05/MODEL-CONTEXT-AND-CACHE.md.
 *
 * Usage:
 *   node scripts/agent-cost-report.mjs
 *   node scripts/agent-cost-report.mjs --in 0.03 --cache-read 0.003 --out 0.12
 *   node scripts/agent-cost-report.mjs --json > report.json
 */

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const BUCKETS = [
  [0, 50_000],
  [50_000, 100_000],
  [100_000, 200_000],
  [200_000, 500_000],
  [500_000, Number.POSITIVE_INFINITY],
];

/** Mirror of DSH's workspace-slug rule: runs of non-alphanumerics collapse to one dash. */
function workspaceSlug(cwd) {
  const core = cwd.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `--${core}--`;
}

function parseArgv(argv) {
  const options = {
    cwd: process.cwd(),
    root: null,
    json: false,
    inputPrice: 0.03,
    cacheReadPrice: 0.003,
    outputPrice: 0.12,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined) throw new Error(`${flag} needs a value`);
      index += 1;
      return next;
    };
    if (flag === "--json") options.json = true;
    else if (flag === "--cwd") options.cwd = path.resolve(value());
    else if (flag === "--root") options.root = path.resolve(value());
    else if (flag === "--in") options.inputPrice = Number(value());
    else if (flag === "--cache-read") options.cacheReadPrice = Number(value());
    else if (flag === "--out") options.outputPrice = Number(value());
    else throw new Error(`unknown flag ${flag}`);
  }
  return options;
}

/** One DSH v4 log is a concatenation of zstd frames, one record per frame. */
function decodeFrames(file) {
  const raw = fs.readFileSync(file);
  const starts = [];
  let cursor = raw.indexOf(ZSTD_MAGIC);
  while (cursor !== -1) {
    starts.push(cursor);
    cursor = raw.indexOf(ZSTD_MAGIC, cursor + ZSTD_MAGIC.length);
  }
  starts.push(raw.length);
  const records = [];
  let skipped = 0;
  for (let index = 0; index < starts.length - 1; index += 1) {
    try {
      records.push(zlib.zstdDecompressSync(raw.subarray(starts[index], starts[index + 1])));
    } catch {
      skipped += 1;
    }
  }
  return { records, skipped };
}

/** Collect every usage-shaped object; DSH nests it under the event that produced it. */
function usageOf(value, sink) {
  const stack = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== "object") continue;
    if (typeof node.inputTokens === "number" && typeof node.outputTokens === "number") sink(node);
    for (const child of Object.values(node)) {
      if (child !== null && typeof child === "object") stack.push(child);
    }
  }
}

function sessionCalls(file) {
  const { records, skipped } = decodeFrames(file);
  const calls = [];
  for (const record of records) {
    for (const line of record.toString("utf8").split("\n")) {
      if (line.length === 0 || !line.includes("inputTokens")) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      usageOf(parsed, (usage) =>
        calls.push({
          input: usage.inputTokens,
          cacheRead: usage.cacheReadTokens ?? 0,
          cacheWrite: usage.cacheWriteTokens ?? 0,
          output: usage.outputTokens,
        }),
      );
    }
  }
  return { calls, skipped };
}

function sessionFiles(root) {
  if (!fs.existsSync(root)) {
    throw new Error(
      `no session log directory at ${root}\n` +
        "pass --root <dir> or --cwd <workspace>; sessions live under $DSH_HOME/sessions/<workspace-slug>/",
    );
  }
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(root, entry.name, "session.v4.jsonl.zstd");
    if (fs.existsSync(file)) files.push({ id: entry.name, file });
  }
  return files;
}

function pad(text, width) {
  return String(text).padEnd(width);
}

function pct(part, whole) {
  return whole === 0 ? "n/a" : `${((100 * part) / whole).toFixed(1)}%`;
}

function money(tokens, pricePerMillion) {
  return `$${((tokens / 1_000_000) * pricePerMillion).toFixed(2)}`;
}

function report(options) {
  const dshHome = process.env.DSH_HOME ?? path.join(homedir(), ".dsh");
  const root = options.root ?? path.join(dshHome, "sessions", workspaceSlug(options.cwd));
  const sessions = sessionFiles(root);

  const totals = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, skipped: 0 };
  const buckets = BUCKETS.map(() => ({ calls: 0, prompt: 0 }));
  const rows = [];
  const firstCalls = [];

  for (const session of sessions) {
    const { calls, skipped } = sessionCalls(session.file);
    totals.skipped += skipped;
    if (calls.length === 0) continue;
    const row = { id: session.id.slice(0, 12), calls: calls.length, prompt: 0, peak: 0 };
    firstCalls.push({ input: calls[0].input, cacheRead: calls[0].cacheRead });
    for (const call of calls) {
      const prompt = call.input + call.cacheRead + call.cacheWrite;
      totals.calls += 1;
      totals.input += call.input;
      totals.cacheRead += call.cacheRead;
      totals.cacheWrite += call.cacheWrite;
      totals.output += call.output;
      row.prompt += prompt;
      row.peak = Math.max(row.peak, prompt);
      const index = BUCKETS.findIndex(([low, high]) => prompt >= low && prompt < high);
      const bucket = buckets[index === -1 ? buckets.length - 1 : index];
      bucket.calls += 1;
      bucket.prompt += prompt;
    }
    rows.push(row);
  }

  const promptTotal = totals.input + totals.cacheRead + totals.cacheWrite;
  const coldCount = firstCalls.filter((call) => call.cacheRead === 0).length;
  const firstPrompt = firstCalls.reduce((sum, call) => sum + call.input + call.cacheRead, 0);
  const firstCached = firstCalls.reduce((sum, call) => sum + call.cacheRead, 0);

  if (options.json) {
    return {
      root,
      sessions: rows.length,
      totals: { ...totals, prompt: promptTotal },
      cacheShare: promptTotal === 0 ? 0 : totals.cacheRead / promptTotal,
      buckets: buckets.map((bucket, index) => ({
        label:
          BUCKETS[index][1] === Number.POSITIVE_INFINITY
            ? `>${BUCKETS[index][0]}`
            : `${BUCKETS[index][0]}-${BUCKETS[index][1]}`,
        ...bucket,
      })),
      coldFirstCalls: coldCount,
      firstCallCacheShare: firstPrompt === 0 ? 0 : firstCached / firstPrompt,
      estimate: {
        cached: (totals.cacheRead / 1_000_000) * options.cacheReadPrice,
        uncached: (totals.input / 1_000_000) * options.inputPrice,
        output: (totals.output / 1_000_000) * options.outputPrice,
        listPrice: ((promptTotal + totals.output) / 1_000_000) * options.inputPrice,
      },
    };
  }

  const lines = [];
  lines.push(`session root  ${root}`);
  lines.push(`sessions      ${rows.length}`);
  lines.push(`model calls   ${totals.calls}`);
  lines.push(`prompt tokens ${(promptTotal / 1e9).toFixed(2)} B`);
  lines.push(
    `cache read    ${(totals.cacheRead / 1e9).toFixed(2)} B  (${pct(totals.cacheRead, promptTotal)} of prompt)`,
  );
  lines.push(`uncached in   ${(totals.input / 1e9).toFixed(2)} B`);
  lines.push(`output        ${(totals.output / 1e6).toFixed(1)} M`);
  if (totals.skipped > 0) {
    lines.push(
      `skipped       ${totals.skipped} undecodable frames (live append or a false frame marker)`,
    );
  }
  lines.push("");

  lines.push(
    `${pad("context per call", 20)}${pad("calls", 9)}${pad("prompt tokens", 16)}${pad("share", 8)}`,
  );
  for (const [index, bucket] of buckets.entries()) {
    const [low, high] = BUCKETS[index];
    const label =
      high === Number.POSITIVE_INFINITY ? `> ${low / 1000}k` : `${low / 1000}-${high / 1000}k`;
    lines.push(
      `${pad(label, 20)}${pad(bucket.calls, 9)}${pad(`${(bucket.prompt / 1e9).toFixed(2)} B`, 16)}${pad(pct(bucket.prompt, promptTotal), 8)}`,
    );
  }
  lines.push("");

  rows.sort((left, right) => right.prompt - left.prompt);
  lines.push("largest sessions by prompt tokens");
  for (const row of rows.slice(0, 8)) {
    lines.push(
      `  ${pad(row.id, 14)}calls=${pad(row.calls, 7)}prompt=${pad(`${(row.prompt / 1e9).toFixed(2)} B`, 10)}peak=${row.peak}`,
    );
  }
  const topShare = rows.slice(0, 8).reduce((sum, row) => sum + row.prompt, 0) / (promptTotal || 1);
  lines.push(`  top 8 = ${(100 * topShare).toFixed(1)}% of prompt tokens`);
  lines.push("");

  lines.push(
    `first calls with no cache hit: ${coldCount} of ${rows.length} sessions; first-call cache share ${pct(firstCached, firstPrompt)}`,
  );
  lines.push("");

  const estimate = {
    cached: (totals.cacheRead / 1e6) * options.cacheReadPrice,
    uncached: (totals.input / 1e6) * options.inputPrice,
    output: (totals.output / 1e6) * options.outputPrice,
  };
  const withCache = estimate.cached + estimate.uncached + estimate.output;
  const listPrice = ((promptTotal + totals.output) / 1e6) * options.inputPrice;
  lines.push(
    `estimated bill  cached ${money(totals.cacheRead, options.cacheReadPrice)} + uncached ${money(totals.input, options.inputPrice)} + output ${money(totals.output, options.outputPrice)} = $${withCache.toFixed(2)}`,
  );
  lines.push(
    `at list input price ${listPrice.toFixed(2)} USD, so cache saved ${pct(listPrice - withCache, listPrice)}`,
  );
  lines.push(
    "  rates are flags (--in, --cache-read, --out); confirm them on your gateway's dashboard",
  );
  return lines.join("\n");
}

const options = parseArgv(process.argv.slice(2));
const output = report(options);
process.stdout.write(`${typeof output === "string" ? output : JSON.stringify(output, null, 2)}\n`);
