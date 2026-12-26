import { describe, expect, it } from "vitest";
import {
  canDraft,
  canDraftFromPermissions,
  expandPermissions,
  hasPermission,
  PERMISSIONS,
  PLATFORM_ONLY_PERMISSIONS,
  primaryRoleFromKeys,
  primaryTeamRole,
  ROLE_PERMISSIONS,
  SERVICE_ROLE_PERMISSIONS,
  STAFF_ROLES,
  TENANT_GRANTABLE_PERMISSIONS,
} from "./permissions";

describe("permissions", () => {
  it("admin role includes publish permissions", () => {
    const perms = expandPermissions(["admin"]);
    expect(perms).toContain(PERMISSIONS.CONTENT_PUBLISH);
    expect(perms).toContain(PERMISSIONS.LAYOUT_PUBLISH);
    expect(perms).toContain(PERMISSIONS.AUTH_MANAGE);
    expect(perms).toContain(PERMISSIONS.ANALYTICS_VIEW);
    expect(perms).toContain(PERMISSIONS.TRACES_VIEW);
  });

  it("trace_viewer role includes traces view only", () => {
    const perms = expandPermissions(["trace_viewer"]);
    expect(perms).toContain(PERMISSIONS.TRACES_VIEW);
    expect(perms).toContain(PERMISSIONS.STOREFRONT_VIEW);
    expect(perms).not.toContain(PERMISSIONS.ANALYTICS_VIEW);
    expect(perms).not.toContain(PERMISSIONS.CONTENT_DRAFT_WRITE);
    expect(perms).not.toContain(PERMISSIONS.TENANT_MANAGE);
  });

  it("editor role includes draft keys but not publish or analytics view", () => {
    const perms = expandPermissions(["editor"]);
    expect(perms).toContain(PERMISSIONS.CONTENT_DRAFT_WRITE);
    expect(perms).toContain(PERMISSIONS.LAYOUT_DRAFT_WRITE);
    expect(perms).not.toContain(PERMISSIONS.CONTENT_PUBLISH);
    expect(perms).not.toContain(PERMISSIONS.LAYOUT_PUBLISH);
    expect(perms).not.toContain(PERMISSIONS.AUTH_MANAGE);
    expect(perms).not.toContain(PERMISSIONS.ANALYTICS_VIEW);
  });

  it("gives workflow export to the role that can start runs, not to a viewer", () => {
    // SRV-DO-05: `POST /api/workflows/runs` requires runtime:define, and a run records its actor permissions. Admin holds every
    // tenant permission (including the new key); the analyst cannot start a run, so granting it there would be inert.
    expect(expandPermissions(["admin"])).toContain(PERMISSIONS.WORKFLOW_EXPORT);
    expect(expandPermissions(["analyst"])).not.toContain(PERMISSIONS.WORKFLOW_EXPORT);
    expect(expandPermissions(["customer"])).not.toContain(PERMISSIONS.WORKFLOW_EXPORT);
  });

  it("gives workflow drafting its own tenant-grantable key, separate from runtime:define", () => {
    // D-019: a draft is not a publish. The key is tenant-grantable (so an org/agent grant can carry it) and distinct
    // from the runtime key that gates publish/retire/start. Only admin among the built-in human roles receives it:
    // editor/publisher stay content roles and do not gain workflow-admin access (Standards review P1).
    const draft = PERMISSIONS.WORKFLOWS_DRAFT;
    expect(draft).toBe("workflows:draft");
    expect(draft).not.toBe(PERMISSIONS.RUNTIME_DEFINE);
    expect(TENANT_GRANTABLE_PERMISSIONS.has(draft)).toBe(true);
    expect(PLATFORM_ONLY_PERMISSIONS.has(draft)).toBe(false);
    expect(ROLE_PERMISSIONS.admin).toContain(draft);
    expect(expandPermissions(["admin"])).toContain(draft);
    for (const role of STAFF_ROLES) {
      if (role === "admin") continue;
      expect(ROLE_PERMISSIONS[role], role).not.toContain(draft);
      expect(expandPermissions([role]), role).not.toContain(draft);
    }
    // Nothing about the new key widens runtime:define's role grants: only the admin bundle holds that key.
    for (const role of STAFF_ROLES) {
      if (role !== "admin")
        expect(ROLE_PERMISSIONS[role], role).not.toContain(PERMISSIONS.RUNTIME_DEFINE);
    }
  });
  it("keeps a vertical's vocabulary out of the kernel union (VER-03 item 7)", () => {
    // `commerce:*` left the kernel entirely: a vertical declares its own names in its manifest and
    // `registerVerticalManifest` rejects a declaration that would shadow a core permission. The analyst
    // role keeps order read access through the `commerce:viewer` role key, which ZITADEL now assigns
    // alongside `analyst` — a platform role cannot hold a vertical key by construction.
    for (const permission of Object.values(PERMISSIONS)) {
      expect(permission.startsWith("commerce:")).toBe(false);
    }
    expect(expandPermissions(["analyst"])).not.toContain("commerce:orders_view");
  });

  it("customer role is storefront view only", () => {
    expect(expandPermissions(["customer"])).toEqual([PERMISSIONS.STOREFRONT_VIEW]);
  });

  it("canDraftFromPermissions matches expanded editor permissions", () => {
    expect(canDraftFromPermissions(["content:draft_write"])).toBe(true);
    expect(canDraftFromPermissions(["page:draft_write"])).toBe(true);
    expect(canDraftFromPermissions(["storefront:view"])).toBe(false);
  });

  it("canDraft follows ROLE_PERMISSIONS not hardcoded role names", () => {
    expect(canDraft(["editor"])).toBe(true);
    expect(canDraft(["admin"])).toBe(true);
    expect(canDraft(["customer"])).toBe(false);
    expect(canDraft([])).toBe(false);
    expect(canDraft(["unknown_role"])).toBe(false);
  });

  it("primaryRoleFromKeys defaults to customer", () => {
    expect(primaryRoleFromKeys([])).toBe("customer");
    expect(primaryRoleFromKeys(["editor"])).toBe("editor");
  });

  it("primaryTeamRole prefers admin over editor", () => {
    expect(primaryTeamRole(["editor", "admin"])).toBe("admin");
    expect(primaryTeamRole(["editor"])).toBe("editor");
    expect(primaryTeamRole([])).toBeNull();
  });

  it("ROLE_PERMISSIONS covers every platform role", () => {
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual(
      [
        "access_manager",
        "admin",
        "analyst",
        "customer",
        "editor",
        "flags_manager",
        "publisher",
        "replay_viewer",
        "trace_viewer",
      ].sort(),
    );
  });

  it("hasPermission checks membership", () => {
    const perms = expandPermissions(["editor"]);
    expect(hasPermission(perms, PERMISSIONS.LAYOUT_DRAFT_WRITE)).toBe(true);
    expect(hasPermission(perms, PERMISSIONS.LAYOUT_PUBLISH)).toBe(false);
  });

  it("tenant admin never receives platform-only permissions", () => {
    const admin = ROLE_PERMISSIONS.admin;
    for (const permission of PLATFORM_ONLY_PERMISSIONS) {
      expect(admin).not.toContain(permission);
    }
    expect(SERVICE_ROLE_PERMISSIONS.platform_operator).toContain(
      PERMISSIONS.RELEASES_PLATFORM_WRITE,
    );
    expect(SERVICE_ROLE_PERMISSIONS.platform_operator).toContain(
      PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE,
    );
    expect(SERVICE_ROLE_PERMISSIONS.platform_operator).toContain(
      PERMISSIONS.PLATFORM_ADMIN_CONTENT_MANAGE,
    );
    expect(SERVICE_ROLE_PERMISSIONS.eval_operator).toContain(PERMISSIONS.EVAL_TENANT_READ);
  });

  it("keeps admin panel/route management platform-only and grants it to existing platform operators", () => {
    const admin = ROLE_PERMISSIONS.admin;
    for (const permission of [
      PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE,
      PERMISSIONS.PLATFORM_ADMIN_CONTENT_MANAGE,
    ]) {
      expect(PLATFORM_ONLY_PERMISSIONS.has(permission)).toBe(true);
      expect(TENANT_GRANTABLE_PERMISSIONS.has(permission)).toBe(false);
      expect(admin).not.toContain(permission);
      for (const role of STAFF_ROLES) {
        expect(ROLE_PERMISSIONS[role]).not.toContain(permission);
      }
    }
    // The service role expands on read; an existing platform_operator needs no role re-provisioning.
    const operator = SERVICE_ROLE_PERMISSIONS.platform_operator;
    expect(operator).toContain(PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE);
    expect(operator).toContain(PERMISSIONS.PLATFORM_ADMIN_CONTENT_MANAGE);
  });

  it("keeps platform LLM management platform-only and grants it to existing platform operators", () => {
    // RFC-LLM §4: platform admin is a platform-org identity with a platform-only permission; tenant
    // admin uses integrations:manage + agent-policy permissions, never this key.
    const permission = PERMISSIONS.PLATFORM_LLM_MANAGE;
    expect(permission).toBe("platform:llm_manage");
    expect(PLATFORM_ONLY_PERMISSIONS.has(permission)).toBe(true);
    expect(TENANT_GRANTABLE_PERMISSIONS.has(permission)).toBe(false);
    expect(ROLE_PERMISSIONS.admin).not.toContain(permission);
    for (const role of STAFF_ROLES) {
      expect(ROLE_PERMISSIONS[role]).not.toContain(permission);
    }
    // No approval/reviewer or agent-policy key implies it, and other service roles do not get it.
    expect(ROLE_PERMISSIONS.editor).not.toContain(permission);
    expect(ROLE_PERMISSIONS.publisher).not.toContain(permission);
    expect(ROLE_PERMISSIONS.analyst).not.toContain(permission);
    // The service role expands on read; an existing platform_operator needs no role re-provisioning.
    expect(SERVICE_ROLE_PERMISSIONS.platform_operator).toContain(permission);
    expect(SERVICE_ROLE_PERMISSIONS.eval_operator).not.toContain(permission);
    expect(SERVICE_ROLE_PERMISSIONS.eval_reader).not.toContain(permission);
  });

  it("keeps admin-UI fallback management platform-only and grants it to existing platform operators", () => {
    // RFC-LOCALE D16/§9: the platform admin-UI fallback language is platform-owned; a tenant role
    // must never be able to set it, and an existing platform_operator gains it without re-provisioning.
    const permission = PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE;
    expect(permission).toBe("platform:admin_language_manage");
    expect(PLATFORM_ONLY_PERMISSIONS.has(permission)).toBe(true);
    expect(TENANT_GRANTABLE_PERMISSIONS.has(permission)).toBe(false);
    expect(ROLE_PERMISSIONS.admin).not.toContain(permission);
    for (const role of STAFF_ROLES) {
      expect(ROLE_PERMISSIONS[role]).not.toContain(permission);
    }
    expect(SERVICE_ROLE_PERMISSIONS.platform_operator).toContain(permission);
    expect(SERVICE_ROLE_PERMISSIONS.eval_operator).not.toContain(permission);
    expect(SERVICE_ROLE_PERMISSIONS.eval_reader).not.toContain(permission);
  });

  it("treats an unlisted permission as platform-only, so a new capability fails closed (AUTH-02)", () => {
    // The model is additive now: the grant list decides what a tenant role may hold, and anything absent from it is
    // platform-only. A permission added to the catalogue without a deliberate grant therefore cannot reach a tenant.
    for (const permission of Object.values(PERMISSIONS)) {
      const granted = TENANT_GRANTABLE_PERMISSIONS.has(permission);
      expect(PLATFORM_ONLY_PERMISSIONS.has(permission)).toBe(!granted);
      expect(ROLE_PERMISSIONS.admin.includes(permission)).toBe(granted);
    }
  });

  it("keeps the cross-tenant capabilities out of every tenant role", () => {
    // These are the permissions whose leak matters: they cross tenants or are platform-wide.
    const crossTenant = [
      PERMISSIONS.RELEASES_PLATFORM_READ,
      PERMISSIONS.RELEASES_PLATFORM_WRITE,
      PERMISSIONS.EVAL_TENANT_READ,
      PERMISSIONS.EVAL_RECORD_WRITE,
      PERMISSIONS.PLATFORM_AUDIT_READ,
      PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE,
      PERMISSIONS.PLATFORM_ADMIN_CONTENT_MANAGE,
      PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE,
      PERMISSIONS.PLATFORM_LLM_MANAGE,
    ];

    for (const permission of crossTenant) {
      expect(TENANT_GRANTABLE_PERMISSIONS.has(permission)).toBe(false);
      for (const role of STAFF_ROLES) {
        expect(ROLE_PERMISSIONS[role]).not.toContain(permission);
      }
    }
  });
});
