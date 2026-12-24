import { describe, expect, it } from "vitest";
import { resolveDemoDirectoryRow } from "./demo-directory";

describe("demo directory row", () => {
  it("uses the demo org and slug from the environment", () => {
    expect(
      resolveDemoDirectoryRow({
        ZITADEL_DEMO_ORG_ID: "org-demo",
        DEMO_STORE_SLUG: "demo-store",
      }),
    ).toEqual({
      orgId: "org-demo",
      slug: "demo-store",
      status: "active",
      provisioningState: "ready",
      isPlatform: "false",
    });
  });

  it("defaults the slug to the demo store", () => {
    expect(resolveDemoDirectoryRow({ ZITADEL_DEMO_ORG_ID: "org-demo" }).slug).toBe("yogastore");
  });

  it("refuses to seed a directory row without a demo org", () => {
    expect(() => resolveDemoDirectoryRow({})).toThrow(
      "ZITADEL_DEMO_ORG_ID is empty — run: pnpm init:zitadel",
    );
  });
});
