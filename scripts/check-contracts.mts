import fs from "node:fs";
import { countCasts, readAllowlist, totalCasts } from "../packages/client/tools/boundary-casts.ts";
import {
  countPathLiterals,
  readSnapshot,
  totalLiterals,
} from "../packages/client/tools/path-literals.ts";
import {
  census,
  contractedDomainViolations,
  deficitOf,
  todoUncontractedCount,
  totals,
} from "../packages/server/tools/route-contracts.ts";

/**
 * `check-contracts` — the CON-03 §5.2 gate, runnable in CI before typecheck.
 *
 * It answers two questions that must not regress:
 *   1. does every route in a **contracted** domain validate its response payload (including raw `c.json` payloads, which the
 *      census's `ok`/`created` counting cannot see)?
 *   2. has the number of hand-spelled client `/api/` paths grown?
 *
 * Both halves already exist as tests; this is the single entry point the finding asked for, so a CI step and a developer run the
 * same checks rather than two implementations. It fails loudly and names the file.
 */

/** Wire-named interfaces outside the contract package: §5.2's second count, which may not grow. */
const WIRE_INTERFACE = {
  baseline: 18,
  measuredAt: "2026-12-01",
};

function countWireInterfaces(): number {
  let total = 0;
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        const source = fs.readFileSync(full, "utf8");
        total += (source.match(/\binterface\s+\w+(?:Response|Request|Payload)\b/g) ?? []).length;
      }
    }
  };
  walk("packages");
  return total;
}

const violations = contractedDomainViolations();
const now = totals(census());
const literalsNow = totalLiterals(countPathLiterals());
const literalsBefore = totalLiterals(readSnapshot());

console.log(
  `routes: ${now.routes}, responders: ${now.responders}, validated: ${now.parsed}, ` +
    `unvalidated responders: ${deficitOf(now)}`,
);
console.log(
  `client cast sites: ${totalCasts(countCasts())} (allowlist ${totalCasts(readAllowlist())})`,
);
console.log(`client /api path literals: ${literalsNow} (snapshot ${literalsBefore})`);
// Aggregate per domain before ranking: sorting per file and labelling by domain reported `auth 24` when auth holds 42.
const domainOf = (file: string): string => {
  const match = /\/domains\/([^/]+)\//.exec(file);
  if (match) return match[1];
  const afterSrc = /\/src\/([^/]+)\//.exec(file);
  return afterSrc ? afterSrc[1] : file;
};
const byDomain = new Map<string, number>();
for (const [file, entry] of Object.entries(census())) {
  const deficit = deficitOf(entry);
  if (deficit <= 0) continue;
  byDomain.set(domainOf(file), (byDomain.get(domainOf(file)) ?? 0) + deficit);
}
const largest = [...byDomain.entries()]
  .sort((a, b) => b[1] - a[1])
  .slice(0, 3)
  .map(([domain, deficit]) => `${domain} ${deficit}`);
console.log(`largest uncontracted: ${largest.join(", ") || "none"}`);
console.log(
  `todo list (domains being migrated piecemeal): ${todoUncontractedCount()} responder(s); ` +
    `all domains: ${deficitOf(now)} unvalidated`,
);

for (const violation of violations) console.error(`  contracted-domain violation: ${violation}`);

const wireInterfaces = countWireInterfaces();
console.log(
  `wire-named interfaces: ${wireInterfaces} (baseline ${WIRE_INTERFACE.baseline}, recorded ${WIRE_INTERFACE.measuredAt})`,
);
const wireInterfacesGrew = wireInterfaces > WIRE_INTERFACE.baseline;
if (wireInterfacesGrew) {
  console.error(`  wire-named interfaces grew: ${WIRE_INTERFACE.baseline} → ${wireInterfaces}`);
}
const literalsGrew = literalsNow > literalsBefore;
if (literalsGrew) {
  console.error(`  client path literals grew: ${literalsBefore} → ${literalsNow}`);
}

process.exitCode = violations.length > 0 || literalsGrew || wireInterfacesGrew ? 1 : 0;
