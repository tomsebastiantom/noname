import {
  census,
  readSnapshot,
  totals,
  writeSnapshot,
} from "../packages/server/tools/route-contracts.ts";

/**
 * CLI for the route/contract census (CON-01, CON-03).
 *
 *   node scripts/route-contracts.mts --write   record a deliberate change
 *   node scripts/route-contracts.mts           report the totals and any drift; exit 1 on drift
 */
const current = census();
const now = totals(current);

if (process.argv.includes("--write")) {
  writeSnapshot(current);
  console.log(
    `wrote the snapshot: ${now.routes} routes, ${now.parsed} parsed, ${now.routes - now.parsed} without a contract`,
  );
} else {
  const snapshot = readSnapshot();
  const before = totals(snapshot);
  console.log(
    `now ${now.routes} routes, ${now.parsed} parsed, ${now.routes - now.parsed} without a contract ` +
      `(snapshot: ${before.routes}/${before.parsed})`,
  );

  const files = new Set([...Object.keys(current), ...Object.keys(snapshot)]);
  const drift = [...files].filter((file) => {
    const a = snapshot[file];
    const b = current[file];
    if (!a || !b) return true;
    return a.routes !== b.routes || a.parsed !== b.parsed;
  });

  for (const file of drift) {
    console.log(
      `  ${file}: ${JSON.stringify(snapshot[file] ?? null)} → ${JSON.stringify(current[file] ?? null)}`,
    );
  }
  process.exitCode = drift.length > 0 ? 1 : 0;
}
