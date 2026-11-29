import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileTransformExpression, validateTransformExpression } from "./expressions";

describe("transform expression boundary", () => {
  it("keeps the expression engine out of the published contract module", () => {
    const contract = readFileSync(new URL("./document.ts", import.meta.url), "utf8");

    // The grammar may validate an expression string; it must not own the JSONata engine.
    expect(contract).not.toMatch(/from "jsonata"/);
    expect(contract).not.toMatch(/compileTransformExpression/);
  });

  it("rejects non-deterministic expressions", () => {
    expect(validateTransformExpression("$now()")).toMatch(/\$now/);
    expect(validateTransformExpression("$random()")).toMatch(/random/);
  });

  it("accepts and compiles a pure mapping", async () => {
    expect(validateTransformExpression('{"name": name}')).toBeNull();
    const expression = compileTransformExpression('{"name": name}');
    await expect(expression.evaluate({ name: "yoga" })).resolves.toEqual({ name: "yoga" });
  });
});
