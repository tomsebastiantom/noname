import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertAdminPanelSpec } from "./admin-layout";

describe("admin panel spec boundary", () => {
  it("rejects a payload that is not a spec", () => {
    // The wire contract types `layout` as an untyped record; this is the boundary that turns it into a Spec.
    expect(() => assertAdminPanelSpec(null)).toThrow(/not an object/);
    expect(() => assertAdminPanelSpec({})).toThrow(/not a spec/);
    expect(() => assertAdminPanelSpec({ root: "page" })).toThrow(/not a spec/);
  });

  it("returns a valid spec and rejects one rooted at AdminShell", () => {
    expect(assertAdminPanelSpec({ root: "page", elements: { page: { type: "Stack" } } })).toEqual({
      root: "page",
      elements: { page: { type: "Stack" } },
    });

    expect(() =>
      assertAdminPanelSpec({ root: "page", elements: { page: { type: "AdminShell" } } }),
    ).toThrow(/panel-only/);
  });
});

describe("contract declarations have one home", () => {
  it("declares EdgeSchemaResponse and LayoutRenderAs only in packages/contracts", () => {
    let output = "";
    try {
      output = execFileSync(
        "git",
        ["grep", "-nE", "type (EdgeSchemaResponse|LayoutRenderAs) *=", "--", "packages"],
        { encoding: "utf8" },
      );
    } catch (cause) {
      if ((cause as { status?: number }).status !== 1) throw cause;
    }

    // Empty on purpose (CON-02, CON-05): both former copies are gone — layout-defaults re-exports the contract union, and eval's lenient probe type is now
    // named for what it is rather than shadowing a contract name. A new local copy fails here.
    const allowed = new Set<string>([]);
    const offenders = output
      .split("\n")
      .filter(Boolean)
      .filter((line) => !line.startsWith("packages/contracts/"))
      .filter((line) => !allowed.has(line.split(":")[0] ?? ""));

    expect(offenders).toEqual([]);
  });

  it("imports the contract types where they are used", () => {
    const prefetch = readFileSync(new URL("./admin-panel-prefetch.ts", import.meta.url), "utf8");
    const loader = readFileSync(new URL("./use-app-page-loader.ts", import.meta.url), "utf8");

    expect(prefetch).toMatch(/from "@noname\/contracts"/);
    expect(loader).toMatch(/from "@noname\/contracts"/);
  });
});
