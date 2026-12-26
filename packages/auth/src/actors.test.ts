import { describe, expect, it } from "vitest";
import { AGENT_ALLOWED_PERMISSIONS, actorHasPermission, intersectAgentPermissions } from "./actors";
import { PERMISSIONS } from "./permissions";
import { registerVerticalManifest } from "./vertical-permissions";

describe("intersectAgentPermissions", () => {
  it("returns draft permissions shared with creator", () => {
    expect(
      intersectAgentPermissions([
        PERMISSIONS.CONTENT_DRAFT_WRITE,
        PERMISSIONS.CONTENT_PUBLISH,
        PERMISSIONS.AUTH_MANAGE,
      ]),
    ).toEqual([PERMISSIONS.CONTENT_DRAFT_WRITE]);
  });

  it("never grants publish or admin to agents", () => {
    expect(
      intersectAgentPermissions(
        [PERMISSIONS.CONTENT_PUBLISH, PERMISSIONS.AUTH_MANAGE],
        [PERMISSIONS.CONTENT_PUBLISH, PERMISSIONS.AUTH_MANAGE],
      ),
    ).toEqual([]);
  });

  it("allows workflow drafting to agents but never runtime:define", () => {
    // D-019: the draft-only workflow key is the one new agent permission; the key that gates publish, retire, start
    // and the legacy runtime definitions stays outside the allowlist.
    expect(AGENT_ALLOWED_PERMISSIONS).toContain(PERMISSIONS.WORKFLOWS_DRAFT);
    expect(AGENT_ALLOWED_PERMISSIONS).not.toContain(PERMISSIONS.RUNTIME_DEFINE);
    expect(
      intersectAgentPermissions(
        [PERMISSIONS.WORKFLOWS_DRAFT, PERMISSIONS.RUNTIME_DEFINE, PERMISSIONS.CONTENT_DRAFT_WRITE],
        [PERMISSIONS.WORKFLOWS_DRAFT, PERMISSIONS.RUNTIME_DEFINE],
      ),
    ).toEqual([PERMISSIONS.WORKFLOWS_DRAFT]);
  });

  it("does not mint workflows:draft from a creator without the key", () => {
    // The creator intersection is the minting policy: holding another draft key (or runtime:define) does not imply
    // workflows:draft, so the agent grant can only carry what the person actually holds.
    expect(
      intersectAgentPermissions(
        [PERMISSIONS.CONTENT_DRAFT_WRITE, PERMISSIONS.RUNTIME_DEFINE],
        [PERMISSIONS.WORKFLOWS_DRAFT],
      ),
    ).toEqual([]);
    // …and when the creator does hold it, omitting a request still yields the agent-holdable pool.
    expect(
      intersectAgentPermissions([
        PERMISSIONS.WORKFLOWS_DRAFT,
        PERMISSIONS.RUNTIME_DEFINE,
        PERMISSIONS.CONTENT_DRAFT_WRITE,
      ]),
    ).toEqual([PERMISSIONS.CONTENT_DRAFT_WRITE, PERMISSIONS.WORKFLOWS_DRAFT]);
  });
});

describe("actorHasPermission", () => {
  registerVerticalManifest({
    id: "ledger",
    permissions: [
      { key: "ledger:read", description: "read entries" },
      { key: "ledger:post", description: "post entries" },
    ],
    roles: { "ledger:clerk": ["ledger:read", "ledger:post"] },
  });

  const actor = (verticalPermissions?: readonly "ledger:read"[]) => ({
    type: "human" as const,
    userId: "user-1",
    permissions: [PERMISSIONS.STOREFRONT_VIEW],
    verticalPermissions,
  });

  it("checks a core key against the core set", () => {
    expect(actorHasPermission(actor(), PERMISSIONS.STOREFRONT_VIEW)).toBe(true);
    expect(actorHasPermission(actor(), PERMISSIONS.AUTH_MANAGE)).toBe(false);
  });

  it("checks a vertical key against the vertical set, not the core one", () => {
    expect(actorHasPermission(actor(["ledger:read"]), "ledger:read")).toBe(true);
    // The two vocabularies are separate lists: a vertical key never appears in `permissions`.
    expect(actor(["ledger:read"]).permissions).not.toContain("ledger:read");
    expect(actorHasPermission(actor(), "ledger:read")).toBe(false);
    expect(actorHasPermission(actor(["ledger:read"]), "ledger:post")).toBe(false);
  });
});
