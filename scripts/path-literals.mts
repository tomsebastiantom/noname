import {
  countPathLiterals,
  readSnapshot,
  totalLiterals,
  writeSnapshot,
} from "../packages/client/tools/path-literals.ts";

/**
 * CLI for the client path-literal census (CON-03).
 *
 *   node scripts/path-literals.mts --write   record a deliberate change
 *   node scripts/path-literals.mts           report; exit 1 only when a count grows
 */
const counts = countPathLiterals();
const total = totalLiterals(counts);

console.log(`now ${total} path literals in ${Object.keys(counts).length} files`);

if (process.argv.includes("--write")) {
  writeSnapshot(counts);
  console.log("recorded");
} else {
  const snapshot = readSnapshot();
  const files = new Set([...Object.keys(counts), ...Object.keys(snapshot)]);
  const grown = [...files]
    .filter((file) => (counts[file] ?? 0) > (snapshot[file] ?? 0))
    .map((file) => `${file}: ${snapshot[file] ?? 0} → ${counts[file] ?? 0}`);

  for (const entry of grown) console.log(`  grew: ${entry}`);
  process.exitCode = grown.length > 0 ? 1 : 0;
}
