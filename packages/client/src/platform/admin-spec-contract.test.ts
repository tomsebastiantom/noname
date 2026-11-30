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

    // Packages that cannot import the contract (no dependency yet) keep a local copy until they can;
    // everything else must import it. Removing these entries is part of adopting contracts package-wide.
    const allowed = new Set([
      "packages/layout-defaults/src/index.ts",
      "packages/eval/src/checks/routes.ts",
    ]);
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
