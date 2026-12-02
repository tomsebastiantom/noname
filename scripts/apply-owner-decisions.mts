import fs from "node:fs";

/**
 * Apply the owner's recorded decisions to the register and the decision log.
 *
 * Source of truth: `docs/2026-11-28/OWNER-DECISIONS-TAKEN.json`. This rewrites each decided row's remainder to start with the decision and
 * end with the implementation work, so the classifiers stop filing it as "waiting on the owner" — the row becomes work, and the decision stays
 * readable in the row itself and in OWNER-DECISIONS.md.
 */
const SOURCE = "docs/2026-11-28/OWNER-DECISIONS-TAKEN.json";
const REGISTER = "docs/2026-11-28/AUDIT-STATUS.json";
const LOG = "docs/2026-11-28/OWNER-DECISIONS.md";

const source = JSON.parse(fs.readFileSync(SOURCE, "utf8"));
const register = JSON.parse(fs.readFileSync(REGISTER, "utf8"));

for (const decision of source.decisions) {
  const row = register[decision.id];
  if (!row) throw new Error(`${decision.id} is not in the register`);
  const record = row[1].includes("Remaining:")
    ? row[1].slice(0, row[1].lastIndexOf("Remaining:")).trimEnd()
    : row[1];
  const settled =
    decision.state === "FIXED"
      ? `**Decided ${decision.date} (owner): ${decision.decision}** ${decision.detail}`
      : `**Decided ${decision.date} (owner): ${decision.decision}** ${decision.detail} Remaining: implement the decision exactly as recorded — no re-deciding, no half-migration.`;
  row[0] = decision.state;
  row[1] = `${record} ${settled}`;
}

fs.writeFileSync(
  REGISTER,
  `${JSON.stringify(
    Object.fromEntries(
      Object.keys(register)
        .sort()
        .map((k) => [k, register[k]]),
    ),
    null,
    2,
  )}\n`,
);

// The log keeps one numbered section per sitting, regenerated from the JSON so it cannot drift.
const log = fs.readFileSync(LOG, "utf8");
const heading = `## Decisions taken ${source.sitting}`;
const start = log.indexOf(heading);
const body = [
  heading,
  "",
  source.note,
  "",
  ...source.decisions.map(
    (decision, index) =>
      `${index + 1}. **\`${decision.id}\`** (${decision.date}) — ${decision.decision} ${decision.detail}`,
  ),
  "",
].join("\n");
const next = start === -1 ? `${log.trimEnd()}\n\n${body}` : `${log.slice(0, start)}${body}`;
fs.writeFileSync(LOG, next);

console.log(`applied ${source.decisions.length} decisions to the register and the log`);
