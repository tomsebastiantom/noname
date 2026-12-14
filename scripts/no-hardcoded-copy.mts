import {
  compareCopy,
  countCopy,
  readAllowlist,
  totalCopy,
  writeAllowlist,
} from "../packages/client/src/no-hardcoded-copy.test-helper.ts";

/**
 * CLI for the hardcoded-copy allowlist (AUDIT-HARDCODED-COPY).
 *
 *   node scripts/no-hardcoded-copy.mts --write   regenerate the snapshot after a conversion
 *   node scripts/no-hardcoded-copy.mts           report; exit 1 if the snapshot and the code disagree
 *
 * `--write` is for seeding the snapshot and for the same commit as a conversion — never to silence a regression.
 */
const counts = countCopy();
const total = totalCopy(counts);

if (process.argv.includes("--write")) {
  writeAllowlist(counts);
  console.log(`wrote the allowlist: ${total} copy sites in ${Object.keys(counts).length} files`);
} else {
  const allowed = readAllowlist();
  const issues = compareCopy(counts, allowed);

  console.log(
    `now ${total} copy sites in ${Object.keys(counts).length} files (proxy for the copy class)`,
  );
  for (const issue of issues) console.log(`  ${issue}`);
  process.exitCode = issues.length ? 1 : 0;
}
