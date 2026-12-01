import { describe, expect, it } from "vitest";
import { census, readSnapshot, totals } from "../tools/route-contracts";

/**
 * The route/contract census (CON-01, CON-03).
 *
 * The audit's "297 registrations / ~294 still cast" was prose. The census now counts, per route file: registrations, responder
 * calls, and how many responders pass a **parsed** payload. The current answer is stark — 281 routes, 271 responders, and
 * **zero** payloads validated against a schema on the server side. That is the finding, measured.
 *
 * The ratchet is on the **deficit** (`routes - parsed`): it may shrink, and it may not grow. A new route therefore has to
 * either carry a contract or be a deliberate snapshot bump someone has to justify.
 *
 * Limitation, stated rather than implied: this is lexical, not AST (no parser is installable this run — TypeScript 7 exposes
 * no compiler API). It is conservative: a payload built into a variable and then passed counts as unparsed, so the deficit is
 * overstated, never flattered.
 */
describe("route contracts", () => {
  const current = census();
  const snapshot = readSnapshot();
  const now = totals(current);
  const before = totals(snapshot);

  it("does not grow the number of routes without a contract", () => {
    const deficitNow = now.routes - now.parsed;
    const deficitBefore = before.routes - before.parsed;

    // `node scripts/route-contracts.mts --write` records a deliberate change; growth has to be argued for.
    expect(deficitNow).toBeLessThanOrEqual(deficitBefore);
  });

  it("does not shrink the number of parsed payloads", () => {
    expect(now.parsed).toBeGreaterThanOrEqual(before.parsed);
  });

  it("does not add an unparsed responder to a file that had none", () => {
    const regressed = Object.keys(current)
      .filter((file) => file in snapshot)
      .filter((file) => {
        const was = snapshot[file].routes - snapshot[file].parsed;
        const is = current[file].routes - current[file].parsed;
        return is > was;
      });

    expect(regressed).toEqual([]);
  });

  it("leaves no file with a contract it had and no longer does", () => {
    const lost = Object.keys(snapshot)
      .filter((file) => file in current)
      .filter((file) => current[file].parsed < snapshot[file].parsed)
      .map((file) => `${file}: ${snapshot[file].parsed} → ${current[file].parsed}`);

    expect(lost).toEqual([]);
  });
});
