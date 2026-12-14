import {
  census,
  deficitOf,
  drift,
  readSnapshot,
  totals,
  writeSnapshot,
} from "../packages/server/src/route-contracts.test-helper.ts";

/**
 * CLI for the route/contract census (CON-01, CON-03).
 *
 *   node scripts/route-contracts.mts --write   record a deliberate change
 *   node scripts/route-contracts.mts           report; exit 1 only when the deficit WORSENS
 *
 * The exit rule is the guard's rule, not "any change": an improvement or a deliberate migration must not fail this.
 */
const current = census();
const snapshot = readSnapshot();
const now = totals(current);
const before = totals(snapshot);

console.log(
  `now ${now.routes} routes, ${now.parsed} parsed, ${deficitOf(now)} without a payload contract ` +
    `(snapshot: ${before.routes}/${before.parsed})`,
);

if (process.argv.includes("--write")) {
  writeSnapshot(current);
  console.log("recorded");
} else {
  for (const entry of drift(current, snapshot)) {
    console.log(`  ${entry.file}: ${JSON.stringify(entry.from)} → ${JSON.stringify(entry.to)}`);
  }
  const worsened =
    deficitOf(now) > deficitOf(before) ||
    now.parsed < before.parsed ||
    drift(current, snapshot).some((entry) => deficitOf(entry.to) > deficitOf(entry.from));
  process.exitCode = worsened ? 1 : 0;
}
