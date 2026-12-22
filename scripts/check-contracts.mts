import {
  census,
  contractedDomainViolations,
  deficitOf,
  todoUncontractedCount,
  totals,
  wireNamedDeclarations,
} from "../packages/server/src/route-contracts.test-helper.ts";

/**
 * `check-contracts` — the CON-03 §5.2 gate, runnable in CI before typecheck.
 *
 * It answers two questions that must not regress:
 *   1. does every route in a **contracted** domain validate its response payload (including raw `c.json` payloads, which the
 *      census's `ok`/`created` counting cannot see)?
 *   2. has the number of wire-named declarations (`interface` or `type` ending Response/Request/Payload) outside
 *      `packages/contracts` grown?
 *
 * Both halves already exist as tests; this is the single entry point the finding asked for, so a CI step and a developer run the
 * same checks rather than two implementations. It fails loudly and names the file.
 */

/** Wire-named declarations outside `packages/contracts`: §5.2's second count, which may not grow. */
const WIRE_INTERFACE = {
  baseline: 0,
  measuredAt: "2026-12-22",
};

const violations = contractedDomainViolations();
const now = totals(census());
console.log(
  `routes: ${now.routes}, responders: ${now.responders}, validated: ${now.parsed}, ` +
    `unvalidated responders: ${deficitOf(now)}`,
);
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

const wireDeclarations = wireNamedDeclarations();
const wireInterfaces = wireDeclarations.length;
console.log(
  `wire-named declarations outside @noname/contracts: ${wireInterfaces} ` +
    `(baseline ${WIRE_INTERFACE.baseline}, recorded ${WIRE_INTERFACE.measuredAt})`,
);
const wireInterfacesGrew = wireInterfaces > WIRE_INTERFACE.baseline;
if (wireInterfacesGrew) {
  console.error(`  wire-named declarations grew: ${WIRE_INTERFACE.baseline} → ${wireInterfaces}`);
  for (const declaration of wireDeclarations) {
    console.error(
      `    ${declaration.file}:${declaration.line} ${declaration.kind} ${declaration.name}`,
    );
  }
}
process.exitCode = violations.length > 0 || wireInterfacesGrew ? 1 : 0;
