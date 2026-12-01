import {
  countCasts,
  readAllowlist,
  totalCasts,
  writeAllowlist,
} from "../packages/client/tools/boundary-casts.ts";

/**
 * CLI for the client boundary-cast allowlist (CON-01).
 *
 *   node scripts/boundary-casts.mts --write   regenerate the snapshot after a migration
 *   node scripts/boundary-casts.mts           report; exit 1 if the snapshot and the code disagree
 */
const counts = countCasts();
const total = totalCasts(counts);

if (process.argv.includes("--write")) {
  writeAllowlist(counts);
  console.log(`wrote the allowlist: ${total} cast sites in ${Object.keys(counts).length} files`);
} else {
  const allowed = readAllowlist();
  const added = Object.keys(counts).filter((file) => !(file in allowed));
  const removed = Object.keys(allowed).filter((file) => !(file in counts));
  const changed = Object.keys(counts).filter(
    (file) => file in allowed && counts[file] !== allowed[file],
  );

  console.log(`now ${total} cast sites in ${Object.keys(counts).length} files (proxy for CON-01)`);
  if (added.length) console.log(`  new cast sites: ${added.join(", ")}`);
  if (changed.length) console.log(`  counts changed: ${changed.join(", ")}`);
  if (removed.length)
    console.log(`  no longer casting (shrink the allowlist): ${removed.join(", ")}`);
  process.exitCode = added.length || removed.length || changed.length ? 1 : 0;
}
