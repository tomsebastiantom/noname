import { describe, expect, it } from "vitest";
import { orgScopedAgentSlug } from "./agent-slug";

describe("orgScopedAgentSlug", () => {
  it("prefixes a tenant-local name with the authenticated organization", () => {
    expect(orgScopedAgentSlug("org-1", "  Live-Assistant ")).toBe("org-1:live-assistant");
  });

  it("canonicalizes an already org-scoped value for the same organization", () => {
    expect(orgScopedAgentSlug("ORG-1", " org-1:Copy-Assistant ")).toBe("org-1:copy-assistant");
  });

  it("refuses a slug carrying another organization's prefix", () => {
    expect(() => orgScopedAgentSlug("org-1", "org-2:copy-assistant")).toThrow(
      /must be scoped to your organization/,
    );
  });

  it("refuses empty names and extra colons", () => {
    expect(() => orgScopedAgentSlug("org-1", "   ")).toThrow(/Invalid slug/);
    expect(() => orgScopedAgentSlug("org-1", "org-1:")).toThrow(/Invalid slug/);
    expect(() => orgScopedAgentSlug("org-1", "org-1:copy:assistant")).toThrow(/one colon/);
  });
});
