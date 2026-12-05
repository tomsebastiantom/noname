#!/usr/bin/env node
/**
 * Builds docs/2026-11-28/AUDIT-190-RECONCILIATION.md from:
 *   - the frozen index: docs/2026-11-26/code-audit/FINDINGS-INDEX.md
 *   - the live status map: docs/2026-11-28/AUDIT-STATUS.json
 *
 * The rows are the source of truth for status; the summary is computed, never typed by hand. Add or
 * change a status by editing the JSON and running this script.
 */
import fs from "node:fs";

const INDEX = "docs/2026-11-26/code-audit/FINDINGS-INDEX.md";
const STATUS_FILE = "docs/2026-11-28/AUDIT-STATUS.json";
const OUT = "docs/2026-11-28/AUDIT-190-RECONCILIATION.md";

const rows = [];
for (const line of fs.readFileSync(INDEX, "utf8").split("\n")) {
  if (!/^\| S[1-4] \|/.test(line)) continue;
  const cells = line.split("|").map((c) => c.trim());
  if (cells.length < 10) continue;
  rows.push({
    sev: cells[1],
    id: cells[2].replace(/`/g, ""),
    cls: cells[3],
    pkg: cells[4],
    finding: cells[5],
    evidence: cells[6],
  });
}

const STATUS = JSON.parse(fs.readFileSync(STATUS_FILE, "utf8"));
const statusOf = (id) => STATUS[id]?.[0] ?? "UNVERIFIED";
const noteOf = (id) => STATUS[id]?.[1] ?? "—";

const bucket = (s) =>
  s.startsWith("FIXED")
    ? "FIXED"
    : s === "PARTIAL"
      ? "PARTIAL"
      : s.startsWith("OPEN")
        ? "OPEN"
        : "UNVERIFIED";

const order = [...new Set(rows.map((r) => r.sev))].sort();
const bySev = new Map(order.map((s) => [s, rows.filter((r) => r.sev === s)]));
const total = { FIXED: 0, PARTIAL: 0, OPEN: 0, UNVERIFIED: 0 };
for (const r of rows) total[bucket(statusOf(r.id))] += 1;

const summaryRow = (sev, list) => {
  const c = { FIXED: 0, PARTIAL: 0, OPEN: 0, UNVERIFIED: 0 };
  for (const r of list) c[bucket(statusOf(r.id))] += 1;
  return `| ${sev} | ${list.length} | ${c.FIXED} | ${c.PARTIAL} | ${c.OPEN} | ${c.UNVERIFIED} |`;
};

const closedBanner = [
  "> **CLOSED AUDIT - deprecated 2026-12-04.** This generated reconciliation belongs to the code-quality audit",
  "> programme, now closed. Do not work from it. Final state: `docs/AUDITS-CLOSED.md` - current backlog:",
  "> `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.",
  "",
  "---",
  "",
  "",
].join("\n");

const header = `# 190-finding audit — live reconciliation

> Source pack: [docs/2026-11-26/code-audit/FINDINGS-INDEX.md](../2026-11-26/code-audit/FINDINGS-INDEX.md)
> (190 findings, frozen). Status data: [AUDIT-STATUS.json](AUDIT-STATUS.json).
> Regenerate with \`node scripts/build-audit-reconciliation.mjs\` — never edit this file by hand.

## Method

Each finding is verified against today's code before its status changes.

- **FIXED** — the cited mechanism exists and a test/commit proves it.
- **PARTIAL** — the mechanism exists for some paths; the remaining paths are named.
- **OPEN** — verified still present.
- **PARKED** — blocked on an owner decision (FINDINGS-STATUS §10/§12/§13/§14).
- **UNVERIFIED** — not yet checked, or the cited evidence moved beyond confident mapping.

## Correction (2026-11-29)

An earlier generated version rendered ids with doubled backticks, so status edits silently no-op'd and
the summary counted findings as verified while the rows still said UNVERIFIED. The register is now
generated from the status JSON; the summary is computed from the rows.

## Summary

| Severity | Findings | Fixed | Partial | Open | Unverified |
|---|---|---|---|---|---|
${order.map((sev) => summaryRow(sev, bySev.get(sev))).join("\n")}
| **total** | **${rows.length}** | **${total.FIXED}** | **${total.PARTIAL}** | **${total.OPEN}** | **${total.UNVERIFIED}** |

`;

let body = "";
for (const sev of order) {
  body += `## ${sev} (${bySev.get(sev).length})\n\n| ID | Package | Class | Finding | Evidence cited | Status | Verification |\n|---|---|---|---|---|---|---|\n`;
  for (const r of bySev.get(sev)) {
    const status = statusOf(r.id);
    body += `| \`${r.id}\` | ${r.pkg} | ${r.cls} | ${r.finding.replace(/\|/g, "\\|")} | ${r.evidence.replace(/\|/g, "\\|")} | **${status}** | ${noteOf(r.id).replace(/\|/g, "\\|")} |\n`;
  }
  body += "\n";
}

fs.writeFileSync(OUT, closedBanner + header + body);
console.log("rows:", rows.length, "counts:", total);
