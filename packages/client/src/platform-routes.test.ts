import { describe, expect, it } from "vitest";
import {
  adminActiveNavFromPath,
  isAdminTemplate,
  isLoginTemplate,
  isPlatformPath,
  platformTemplateFromPath,
  ROUTE_TABLE,
  requiresAuthPath,
  resolveRoute,
} from "./platform-routes";

/**
 * URLs the hand-written table served before CLI-01 derived it from the layout catalogue (29 entries, 28 distinct paths:
 * `/admin` is both an exact entry and a prefix entry). Fields are checked against the catalogue in
 * `layout-catalogue.test.ts`; this list is the guard against a path quietly disappearing from the derivation.
 */
const SHIPPED_PATHS = [
  "/account",
  "/account/communication-preferences",
  "/account/notifications",
  "/account/security",
  "/admin",
  "/admin/",
  "/admin/content",
  "/admin/forms",
  "/admin/layout",
  "/admin/orders",
  "/admin/pages",
  "/admin/pages/tree",
  "/admin/platform",
  // L59: the account page, the only admin URL added after the hand-written table was replaced.
  "/admin/settings/account",
  "/admin/settings/agents",
  // F4 G7 (L37): the review and policy siblings under the agents surface. Listed here for the same reason as /signup:
  // dropping one from the catalogue must fail this guard instead of silently 404ing the only review surface.
  "/admin/settings/agents/policy",
  "/admin/settings/agents/review",
  "/admin/settings/analytics",
  "/admin/settings/audiences",
  "/admin/settings/auth",
  "/admin/settings/domain",
  "/admin/settings/flags",
  "/admin/settings/integrations",
  "/admin/settings/login",
  "/admin/settings/replay",
  "/admin/settings/scope",
  "/admin/settings/security",
  "/admin/settings/traces",
  "/admin/settings/users",
  "/admin/workflows",
  "/admin/workflows/:workflowId",
  "/auth/callback",
  "/f",
  "/login",
  // G3: the self-serve acquisition page. Not part of the original hand-written table, listed here so a later edit
  // that drops it from the catalogue fails this guard rather than silently 404ing the only way to get a tenant.
  "/signup",
];

describe("route table", () => {
  it("keeps every URL the hand-written table served", () => {
    const paths = [...new Set(ROUTE_TABLE.map((route) => route.path))].sort();
    expect(paths).toEqual(SHIPPED_PATHS);
  });

  it("keeps the /admin exact and prefix entries as separate declarations", () => {
    expect(ROUTE_TABLE.some((route) => route.path === "/admin" && !route.prefix)).toBe(true);
    expect(ROUTE_TABLE.some((route) => route.path === "/admin" && route.prefix)).toBe(true);
  });
});

describe("route matching", () => {
  it.each([
    // Longest path wins: a deeper panel beats the /admin and /account prefixes.
    ["/admin/pages/tree", "admin_pages_tree"],
    ["/admin/pages/tree/folder", "admin_pages_tree"],
    ["/admin/pages", "admin_pages"],
    ["/admin/orders/42", "admin_orders"],
    ["/admin/content/page", "admin_content"],
    ["/admin/settings/security", "admin_account"],
    // The nested agent panels beat their parent exact path (longest match first) and share its nav highlight.
    ["/admin/settings/agents", "admin_agents"],
    ["/admin/settings/agents/review", "admin_agents_review"],
    ["/admin/settings/agents/policy", "admin_agents_policy"],
    ["/account/communication-preferences", "account_communication_preferences"],
    ["/account/security/sessions", "account_security"],
    // Exact entries and the shell entries they live under.
    ["/admin", "admin_home"],
    ["/admin/", "admin_home"],
    ["/admin/forms", "admin_forms"],
    ["/admin/platform", "admin_platform"],
    ["/admin/workflows", "admin_workflows"],
    ["/admin/workflows/new", "admin_workflows_editor"],
    ["/admin/workflows/0b1f0d3e-2c63-4b6c-9a3d-6f6b1a0c1c11", "admin_workflows_editor"],
    ["/admin/settings/auth", "admin_auth"],
    ["/admin/settings/login", "admin_auth"],
    ["/admin/settings/traces", "admin_traces"],
    ["/account", "admin_home"],
    ["/account/unknown", "admin_home"],
    ["/f", "form_page"],
    ["/f/spring-form", "form_page"],
    ["/login", "login"],
    ["/auth/callback", "login"],
    ["/signup", "signup"],
  ])("maps %s to %s", (pathname, template) => {
    expect(isPlatformPath(pathname)).toBe(true);
    expect(platformTemplateFromPath(pathname)).toBe(template);
  });

  it("keeps the legacy startsWith match for /admin and /account", () => {
    // No route names these paths, but the shell has always answered them; the derived table must not narrow that.
    expect(platformTemplateFromPath("/adminif")).toBe("admin_home");
    expect(platformTemplateFromPath("/accounting")).toBe("admin_home");
  });

  it("treats non-prefix routes as exact", () => {
    expect(isPlatformPath("/login/extra")).toBe(false);
    expect(isPlatformPath("/auth/callback/extra")).toBe(false);
    expect(resolveRoute("/login/extra")).toEqual({ kind: "storefront" });
  });

  it("keeps public URLs public and the platform shells signed-in", () => {
    expect(requiresAuthPath("/f/spring-form")).toBe(false);
    expect(requiresAuthPath("/login")).toBe(false);
    expect(requiresAuthPath("/auth/callback")).toBe(false);
    expect(requiresAuthPath("/admin/pages")).toBe(true);
    expect(requiresAuthPath("/account/notifications")).toBe(true);
    expect(requiresAuthPath("/checkout")).toBe(false);
  });

  it("resolves platform and storefront routes", () => {
    expect(resolveRoute("/admin/pages")).toEqual({
      kind: "platform",
      template: "admin_pages",
      requiresAuth: true,
    });
    expect(resolveRoute("/checkout")).toEqual({ kind: "storefront" });
  });

  it("highlights the nav item the layout declares", () => {
    expect(adminActiveNavFromPath("/admin/orders/42")).toBe("orders");
    expect(adminActiveNavFromPath("/admin/settings/traces")).toBe("traces");
    expect(adminActiveNavFromPath("/admin/settings/login")).toBe("auth");
    // The merged account page and its security alias highlight the shell's single account item.
    expect(adminActiveNavFromPath("/admin/settings/security")).toBe("account");
    expect(adminActiveNavFromPath("/account/security")).toBe("account_security");
    // The agent review siblings declare `nav: "agents"`, so the sidebar item stays lit on a deeper URL.
    expect(adminActiveNavFromPath("/admin/settings/agents/review")).toBe("agents");
    expect(adminActiveNavFromPath("/admin/settings/agents/policy")).toBe("agents");
    expect(adminActiveNavFromPath("/f/spring-form")).toBe("");
    expect(adminActiveNavFromPath("/checkout")).toBe("");
  });

  it("classifies templates", () => {
    expect(isAdminTemplate("admin_pages")).toBe(true);
    expect(isAdminTemplate("admin_shell")).toBe(false);
    expect(isAdminTemplate("login")).toBe(false);
    expect(isLoginTemplate("login")).toBe(true);
    expect(isLoginTemplate("admin_login")).toBe(false);
  });
});
