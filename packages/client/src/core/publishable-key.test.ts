import { describe, expect, it } from "vitest";
import { bootstrapSlugFromHost } from "./publishable-key";

/**
 * The bootstrap lookup asks `/api/tenants/<slug>/bootstrap`. Deriving the slug by splitting the hostname
 * on `.` and taking the first label was wrong twice: a preview host (`preview.<slug>.<tld>`) asked for
 * the tenant `preview`, and an infrastructure host asked for `www`/`admin`.
 */
describe("bootstrapSlugFromHost", () => {
  it("resolves the tenant behind a preview host", () => {
    expect(bootstrapSlugFromHost("preview.yogastore.localhost")).toBe("yogastore");
  });

  it("does not resolve an infrastructure host to a tenant", () => {
    expect(bootstrapSlugFromHost("admin.example.com")).toBe("");
    expect(bootstrapSlugFromHost("www.example.com")).toBe("");
  });

  it("resolves an ordinary tenant host", () => {
    expect(bootstrapSlugFromHost("yogastore.localhost:5173")).toBe("yogastore");
  });
});
