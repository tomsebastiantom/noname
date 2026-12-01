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
const violations = contractedDomainViolations();
const now = totals(census());
const literalsNow = totalLiterals(countPathLiterals());
const literalsBefore = totalLiterals(readSnapshot());

console.log(
  `routes: ${now.routes}, responders: ${now.responders}, validated: ${now.parsed}, ` +
    `unvalidated responders: ${deficitOf(now)}`,
);
console.log(`client /api path literals: ${literalsNow} (snapshot ${literalsBefore})`);
console.log(`not yet contracted (TODO_UNCONTRACTED): ${todoUncontractedCount()} responder(s)`);

for (const violation of violations) console.error(`  contracted-domain violation: ${violation}`);

const literalsGrew = literalsNow > literalsBefore;
if (literalsGrew) {
  console.error(`  client path literals grew: ${literalsBefore} → ${literalsNow}`);
}

process.exitCode = violations.length > 0 || literalsGrew ? 1 : 0;
