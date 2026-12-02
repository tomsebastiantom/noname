import fs from "node:fs";
import { isOwnerDecision } from "./lib/row-state.mjs";

/**
 * Generate `docs/2026-11-28/WORK-QUEUE.md` — the remaining audit work as a numbered, grouped list.
 *
 * Why: the register's PARTIAL rows carry a prose remainder, which reads as "something is half-done" rather than "here is the next unit of
 * work". Each remaining row becomes one numbered item with a concrete action, so work can be attached one at a time and the count is a
 * number at the top rather than an impression.
 */

const REGISTER = "docs/2026-11-28/AUDIT-STATUS.json";
const OUT = "docs/2026-11-28/WORK-QUEUE.md";

const register = JSON.parse(fs.readFileSync(REGISTER, "utf8"));
const rows = Object.entries(register).map(([id, value]) => ({
  id,
  state: value[0],
  text: String(value[1]),
}));

const NEEDS_OWNER =
  /(?:Owner decision required|Decision needed \(owner\)|Parked \d{4}-\d{2}-\d{2} \(decision section|decide \(a\) or \(b\)|pending that decision|an owner decision)/i;
const SETTLED = /\*\*(?:Decided|Unblocked|Re-scoped) \d{4}-\d{2}-\d{2}/;
function remainderOf(text: string): string {
  const at = text.lastIndexOf("Remaining:");
  return at === -1 ? "" : text.slice(at + "Remaining:".length);
}
const decisions = rows.filter(
  (row) =>
    row.state !== "FIXED" &&
    NEEDS_OWNER.test(remainderOf(row.text)) &&
    !SETTLED.test(remainderOf(row.text)),
);
const remaining = rows.filter((row) => row.state !== "FIXED" && !decisions.includes(row));

const total = rows.length;
const fixed = rows.filter((row) => row.state === "FIXED").length;

/** Repair the mojibake the register carries from an earlier pass, so the queue reads cleanly. */
function clean(value: string): string {
  return value
    .replaceAll("â€”", "—")
    .replaceAll("â€“", "–")
    .replaceAll("â€¦", "…")
    .replaceAll("Â§", "§")
    .replaceAll("â†’", "→")
    .replaceAll("â€œ", "\u201c")
    .replaceAll("â€\u009d", "\u201d");
}

/** The concrete next action: the remainder text, else the row itself. */
function action(row) {
  const at = row.text.lastIndexOf("Remaining:");
  const remainder = at === -1 ? "" : row.text.slice(at + "Remaining:".length).trim();
  const source = remainder || row.text;
  return clean(source).replace(/\s+/g, " ").slice(0, 400);
}

/** Group by the row id's domain prefix, which is how the audit organises them. */
function groupOf(id) {
  const [prefix] = id.split("-");
  const names = {
    AUTH: "auth + identity",
    CLI: "client shell",
    CON: "contracts + client boundary",
    CAT: "catalog + capabilities",
    DOC: "documents",
    EVAL: "eval",
    EXT: "extensions",
    LAY: "layout",
    SEED: "seeding",
    SHD: "shared",
    SRV: "server",
    VER: "verticals",
    WRK: "workers + edge",
  };
  return names[prefix] ?? "other";
}

function ordered(items) {
  return [...items].sort((a, b) => a.id.localeCompare(b.id));
}

function groupBy(items) {
  const groups = new Map();
  for (const item of ordered(items)) {
    const group = groupOf(item.id);
    groups.set(group, [...(groups.get(group) ?? []), item]);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

const lines = [];
lines.push("# Work queue — the remaining audit work as numbered items");
lines.push("");
lines.push(
  "Generated from `AUDIT-STATUS.json` by `scripts/build-work-queue.mts`; regenerate instead of editing.",
);
lines.push("");
lines.push("## Counts");
lines.push("");
lines.push("| | count |");
lines.push("|---|---|");
lines.push(`| findings in the pack | ${total} |`);
lines.push(`| closed | **${fixed}** |`);
lines.push(`| remaining rows | ${total - fixed} |`);
lines.push(`| of those: owner decisions | **${decisions.length}** |`);
lines.push(`| of those: work items | **${remaining.length}** |`);
lines.push("");
lines.push(
  `So: **${fixed} of ${total}** closed, and **${remaining.length} attachable work items** plus ${decisions.length} decisions.`,
);
lines.push("");
lines.push("## A. Owner decisions (blocked until answered)");
lines.push("");
lines.push("These cannot be worked as written work; each states what is being decided.");
lines.push("");
decisions.forEach((row, index) => {
  lines.push(
    `${index + 1}. **D-${String(index + 1).padStart(2, "0")} · \`${row.id}\`** — ${action(row)}`,
  );
});
lines.push("");
lines.push("## B. Work items (attachable one at a time)");
lines.push("");
lines.push("Each item is one unit: a row id, and the concrete action that closes it.");
lines.push("");
let n = 0;
for (const [group, items] of groupBy(remaining)) {
  lines.push(`### ${group} (${items.length})`);
  lines.push("");
  for (const row of items) {
    n += 1;
    lines.push(`- [ ] **W-${String(n).padStart(3, "0")} · \`${row.id}\`** — ${action(row)}`);
  }
  lines.push("");
}
fs.writeFileSync(OUT, `${lines.join("\n").trimEnd()}\n`);
console.log(
  `wrote ${OUT}: ${fixed}/${total} closed, ${remaining.length} work items, ${decisions.length} decisions`,
);
