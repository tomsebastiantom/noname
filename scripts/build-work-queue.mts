import fs from "node:fs";
import { isOwnerDecision } from "./lib/row-state.mjs";

/**
 * Generate `docs/2026-11-28/WORK-QUEUE.md` — the remaining audit work as a numbered, ordered list.
 *
 * Two views of the same list:
 *   - **attack order**: W-numbers are assigned in the order work will be taken, so `W-001` is literally next;
 *   - **by area**: the same items grouped, for reading and for spreading across a session.
 *
 * The attack order is the goal's execution order first (the big specified rounds and the S1 fix), then the remaining items by the size of the
 * area they belong to — largest first, which is how the audit itself organises the long tail.
 */

const REGISTER = "docs/2026-11-28/AUDIT-STATUS.json";
const OUT = "docs/2026-11-28/WORK-QUEUE.md";

/** The order the goal states; these come first, in this order, because they are the specified rounds. */
const PRIORITY = [
  "SRV-ID-02",
  "SRV-C-03",
  "CLI-09",
  "SRV-EX-06",
  "SRV-DO-04",
  "SRV-CM-05",
  "SRV-CM-06",
];

const register = JSON.parse(fs.readFileSync(REGISTER, "utf8"));
const rows = Object.entries(register).map(([id, value]) => ({
  id,
  state: value[0],
  text: String(value[1]),
}));

const after = (text, label) => {
  const at = text.lastIndexOf(label);
  return at === -1 ? "" : text.slice(at + label.length);
};

/** Repair the mojibake older rows carry, so the queue reads cleanly. */
function clean(value) {
  return value
    .replaceAll("â€”", "—")
    .replaceAll("â€“", "–")
    .replaceAll("â€¦", "…")
    .replaceAll("Â§", "§")
    .replaceAll("â†’", "→")
    .replaceAll("â€œ", "\u201c")
    .replaceAll("â€\u009d", "\u201d");
}

function action(row) {
  const flat = (value: string) => value.replaceAll("**", "");
  // A row is a history: the original finding, then one paragraph per increment. The CURRENT state is the last paragraph, and a `Remaining:` token that sits in the
  // opening text describes work that may be years old. Prefer the last paragraph, and only use the Remaining clause when it lives in the row's second half.
  // A row is a history: the opening text describes work that may be long finished. The current state is the END of the row, so when the `Remaining:` token sits in the
  // opening text the item shows the tail (marked with an ellipsis) instead of an opening paragraph dressed up as remaining work.
  const remainderAt = row.text.lastIndexOf("Remaining:");
  const remainder =
    remainderAt > row.text.length * 0.5
      ? after(row.text, "Remaining:").trim()
      : `\u2026${row.text.slice(-430)}`;
  // A decided row's instruction is "implement the decision", which tells the reader nothing; show the decision itself.
  if (!remainder || remainder.startsWith("implement the decision exactly as recorded")) {
    const decided = /\*\*Decided [\d-]+ \(owner\):([\s\S]*?)(?= Remaining:|$)/.exec(row.text);
    if (decided) {
      const body = clean(decided[1])
        .replace(/\s+/g, " ")
        .replace(/\s*\*\*\s*$/, "")
        .trim();
      return flat(`Decided - ${body}`).slice(0, 430);
    }
  }
  return clean(remainder).replace(/\s+/g, " ").slice(0, 430);
}

const GROUP_NAMES = {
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
const groupOf = (id) => GROUP_NAMES[id.split("-")[0]] ?? "other";

// SKIPPED rows are decisions to stop, not pending work: they leave the list and are counted separately in the footer.
const remainingAll = rows.filter((row) => row.state !== "FIXED" && row.state !== "SKIPPED");
const decisions = remainingAll.filter((row) => isOwnerDecision(row.text));
const work = remainingAll.filter((row) => !isOwnerDecision(row.text));

// Attack order: the goal's specified rounds, then the long tail by area size (largest first), then by id.
const byId = new Map(work.map((row) => [row.id, row]));
const pinned = PRIORITY.map((id) => byId.get(id)).filter(Boolean);
const areaSize = new Map();
for (const row of work) areaSize.set(groupOf(row.id), (areaSize.get(groupOf(row.id)) ?? 0) + 1);
const rest = work
  .filter((row) => !PRIORITY.includes(row.id))
  .sort((a, b) => {
    const byArea = (areaSize.get(groupOf(b.id)) ?? 0) - (areaSize.get(groupOf(a.id)) ?? 0);
    return byArea !== 0 ? byArea : a.id.localeCompare(b.id);
  });
const attackOrder = [...pinned, ...rest];

// W-numbers follow the attack order.
const number = new Map(
  attackOrder.map((row, index) => [row.id, `W-${String(index + 1).padStart(3, "0")}`]),
);

const total = rows.length;
const fixed = rows.filter((row) => row.state === "FIXED").length;
const pad = (n) => String(n).padStart(3, "0");

const lines = [];
lines.push("# Work queue — the remaining audit work, in the order it will be attacked");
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
const _skippedRowsHere = rows.filter((row) => row.state === "SKIPPED");
const skippedRowsHere = rows.filter((row) => row.state === "SKIPPED");
lines.push(`| closed | **${fixed}** |`);
if (skippedRowsHere.length > 0) {
  lines.push(
    `| skipped (decision to stop) | **${skippedRowsHere.length}** — ${skippedRowsHere.map((row) => row.id).join(", ")} |`,
  );
}
if (skippedRowsHere.length > 0)
  lines.push(
    `| skipped (decision to stop) | **${skippedRowsHere.length}** — ${skippedRowsHere.map((row) => row.id).join(", ")} |`,
  );
lines.push();
lines.push(`| remaining rows | ${total - fixed} |`);
lines.push(`| of those: work items | **${work.length}** |`);
lines.push(`| of those: owner decisions still open | **${decisions.length}** |`);
lines.push("");
lines.push(
  "Owner decisions are taken on the recorded recommendation (standing authorisation, 2026-12-01), so nothing waits here for a person.",
);
lines.push("");
lines.push("## Attack order — next first");
lines.push("");
lines.push(
  "The first block is the goal's specified rounds (the S1 fix and the big-bang refactors). After that the long tail runs largest area first.",
);
lines.push("");
for (const row of attackOrder.slice(0, 20)) {
  lines.push(`- [ ] **${number.get(row.id)} · \`${row.id}\`** — ${action(row)}`);
}
if (attackOrder.length > 20) {
  lines.push("");
  lines.push(`…then ${attackOrder.length - 20} more, by area below.`);
}
lines.push("");

if (decisions.length > 0) {
  lines.push("## Owner decisions still open");
  lines.push("");
  decisions.forEach((row, index) => {
    lines.push(`${index + 1}. **\`${row.id}\`** — ${action(row)}`);
  });
  lines.push("");
}

lines.push("## The same items grouped by area");
lines.push("");
const groups = new Map();
for (const row of attackOrder)
  groups.set(groupOf(row.id), [...(groups.get(groupOf(row.id)) ?? []), row]);
for (const [group, items] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  lines.push(`### ${group} (${items.length})`);
  lines.push("");
  for (const row of items) {
    lines.push(`- [ ] **${number.get(row.id)} · \`${row.id}\`** — ${action(row)}`);
  }
  lines.push("");
}

const closedBanner = [
  "> **CLOSED AUDIT — deprecated 2026-12-04.** This generated queue belongs to the code-quality audit programme, now closed.",
  "> Do not pick work from it. Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.",
  "",
  "---",
  "",
  "",
].join("\n");
fs.writeFileSync(OUT, `${closedBanner}${lines.join("\n").trimEnd()}\n`);
console.log(
  `wrote ${OUT}: ${fixed}/${total} closed, ${work.length} work items in attack order, ${decisions.length} decisions open`,
);
void pad;
