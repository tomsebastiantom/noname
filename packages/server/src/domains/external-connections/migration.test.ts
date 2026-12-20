import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  new URL("../../../drizzle/0019_external_connections.sql", import.meta.url),
  "utf8",
);

describe("0019 external connections migration", () => {
  it("creates org-scoped connections and explicit grants", () => {
    expect(migration).toContain('CREATE TABLE "external_connections"');
    expect(migration).toContain('CREATE TABLE "external_connection_grants"');
    expect(migration).toContain('"org_id" text NOT NULL');
    expect(migration).toContain('"user_id" text NOT NULL');
    expect(migration).toContain('"token_hash" text NOT NULL');
    expect(migration).toContain("external_connections_token_hash_unique");
    expect(migration).toContain("external_connection_grants_connection_capability_unique");
  });

  it("stores no plaintext credential and rejects wildcard grants at the database", () => {
    expect(migration).not.toContain('"token" text');
    expect(migration).not.toContain('"credential" text');
    expect(migration).toContain("NOT LIKE '%*%'");
    expect(migration).toContain("external_connections_revoked_status_check");
  });

  it("does not edit or depend on old migrations; it is a new forward migration", () => {
    expect(migration).not.toContain('ALTER TABLE "run_refs"');
    expect(migration).not.toContain("workflow_runs");
    expect(migration).not.toContain("INSERT INTO");
  });
});
