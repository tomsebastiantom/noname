import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  census,
  contractedDomainViolations,
  deficitOf,
  drift,
  readSnapshot,
  TODO_UNCONTRACTED,
  todoUncontractedCount,
  totals,
  unlistedContractedDomains,
  wireNamedDeclarations,
  wireNamedDeclarationsInSource,
} from "./route-contracts.test-helper";

/**
 * The route/contract census (CON-01, CON-03).
 *
 * The audit's "297 registrations / ~294 still cast" was prose. The census counts, per route file: registrations, responder
 * calls, and how many responders pass a **parsed** payload. Current answer: **278 routes, 271 responders, 153 parsed** — where
 * `parsed` means the responder hands its payload to a contract schema. Every other responder is still counted, so the number moves
 * only by migrating a route, never by editing the prose.
 *
 * The ratchet is on the **deficit** (`routes - parsed`): it may shrink, and it may not grow. A new file counts against a zero
 * baseline, so adding unparsed routes cannot be hidden by removing them elsewhere — that bypass existed in the first version.
 *
 * Limitation, stated rather than implied: lexical, not AST (no parser is installable this run), and conservative — a payload
 * built into a variable and then passed counts as unparsed. The deficit is therefore overstated, never flattered.
 */
describe("route contracts", () => {
  const current = census();
  const snapshot = readSnapshot();
  const now = totals(current);
  const before = totals(snapshot);

  it("does not grow the number of routes without a contract", () => {
    expect(deficitOf(now)).toBeLessThanOrEqual(deficitOf(before));
  });

  it("does not lose a parsed payload", () => {
    expect(now.parsed).toBeGreaterThanOrEqual(before.parsed);
  });

  it("counts a new file against its own zero baseline", () => {
    // The first version filtered to files already in the snapshot, so a new unparsed file was invisible.
    const regressed = drift(current, snapshot)
      .filter((entry) => deficitOf(entry.to) > deficitOf(entry.from))
      .map((entry) => `${entry.file}: ${deficitOf(entry.from)} → ${deficitOf(entry.to)}`);

    expect(regressed).toEqual([]);
  });

  it("keeps every contracted domain fully contracted", () => {
    // CON-03 §5.2's ratchet. Evaluated against the working tree, so a route added to a contracted domain without a descriptor fails
    // here — regenerating the snapshot does not help, which is the difference between a family that is finished and one that looks it.
    expect(contractedDomainViolations()).toEqual([]);
    // And the reverse: a fully contracted domain missing from the list would mean the ratchet protects less than it claims.
    expect(unlistedContractedDomains()).toEqual([]);
  });

  it("lists only domains that actually have unvalidated responders", () => {
    // A TODO entry for a fully contracted domain would be rot, and the visible count must match the census rather than be typed.
    // TODO entries name the `http` directory, while the census keys files, so the deficit is summed under each prefix.
    const deficitUnder = (prefix: string) =>
      Object.entries(census())
        .filter(([file]) => file.startsWith(prefix))
        .reduce((sum, [, entry]) => sum + deficitOf(entry), 0);

    const stale = TODO_UNCONTRACTED.filter((entry) => deficitUnder(entry.domain) === 0).map(
      (entry) => entry.domain,
    );

    expect(stale).toEqual([]);
    // The printed count is the summed deficit of the listed domains, computed rather than typed. A fully contracted tree makes it
    // zero, which is the goal — what may not happen is a stale entry or a number that disagrees with the census.
    const listedDeficit = TODO_UNCONTRACTED.reduce(
      (sum, entry) => sum + deficitUnder(entry.domain),
      0,
    );
    expect(todoUncontractedCount()).toBe(listedDeficit);
  });

  it("leaves no file with a contract it no longer has", () => {
    const lost = drift(current, snapshot)
      .filter((entry) => entry.to.parsed < entry.from.parsed)
      .map((entry) => `${entry.file}: ${entry.from.parsed} → ${entry.to.parsed}`);

    expect(lost).toEqual([]);
  });
});

describe("wire-named declaration ratchet", () => {
  function removeTempDir(dir: string): void {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
    } catch (error) {
      // Windows can hold a temp directory handle past the retry budget; the assertions are done.
      if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      console.warn(`wire ratchet temp dir was not removed after EPERM: ${dir}`);
    }
  }

  it("counts interface and type-alias wire names, but not imports or non-wire aliases", () => {
    const source = [
      "import { type ImportedRequest } from './somewhere';",
      "export interface ThingResponse { ok: boolean }",
      "export type OtherRequest = { ok: boolean };",
      "type InternalPayload = string;",
      "type PlainType = string;",
      "// type CommentedPayload = string;",
    ].join("\n");

    expect(wireNamedDeclarationsInSource(source, "sample.ts")).toEqual([
      {
        file: "sample.ts",
        line: 2,
        name: "ThingResponse",
        kind: "interface",
      },
      {
        file: "sample.ts",
        line: 3,
        name: "OtherRequest",
        kind: "type",
      },
      {
        file: "sample.ts",
        line: 4,
        name: "InternalPayload",
        kind: "type",
      },
    ]);
  });

  it("counts a type alias whose generic parameters contain nested angle brackets", () => {
    const source = "export type GenericResponse<T extends Record<string, string>> = { value: T };";

    expect(wireNamedDeclarationsInSource(source)).toEqual([
      {
        file: "<source>",
        line: 1,
        name: "GenericResponse",
        kind: "type",
      },
    ]);
  });

  it("flags a newly introduced type alias outside packages/contracts and ignores the contract package", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "wire-ratchet-")).replaceAll("\\", "/");
    try {
      const contracts = `${tempRoot}/packages/contracts/src`;
      const server = `${tempRoot}/packages/server/src`;
      mkdirSync(contracts, { recursive: true });
      mkdirSync(server, { recursive: true });
      writeFileSync(
        `${contracts}/contract.ts`,
        "export type ContractResponse = { ok: boolean };\n",
      );
      writeFileSync(
        `${server}/new-wire.ts`,
        "export type NewEndpointResponse = { ok: boolean };\n",
      );

      const declarations = wireNamedDeclarations(
        [`${tempRoot}/packages`],
        [`${tempRoot}/packages/contracts`],
      );

      expect(declarations).toHaveLength(1);
      expect(declarations[0]).toMatchObject({
        file: `${server}/new-wire.ts`,
        line: 1,
        name: "NewEndpointResponse",
        kind: "type",
      });
    } finally {
      removeTempDir(tempRoot);
    }
  });

  it("keeps the working tree at zero wire-named declarations outside @noname/contracts", () => {
    expect(wireNamedDeclarations()).toEqual([]);
  });
});
