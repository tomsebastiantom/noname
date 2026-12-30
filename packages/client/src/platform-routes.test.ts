import { describe, expect, it } from "vitest";
import {
  adminActiveNavFromPath,
  isAdminCandidatePath,
  isLoginTemplate,
  isPlatformPath,
  platformTemplateFromPath,
  ROUTE_TABLE,
  requiresAuthPath,
  resolveRoute,
} from "./platform-routes";

/** Only bootstrap/auth, public and storefront-account URLs remain in the static table. */
const SHIPPED_PATHS = [
  "/account/communication-preferences",
  "/account/notifications",
  "/account/security",
  "/auth/callback",
  "/f",
  "/login",
  "/signup",
];

describe("non-admin route table", () => {
  it("contains no static admin path", () => {
    const paths = [...new Set(ROUTE_TABLE.map((route) => route.path))].sort();
    expect(paths).toEqual(SHIPPED_PATHS);
    expect(paths.some((path) => path === "/admin" || path.startsWith("/admin/"))).toBe(false);
  });

  it("keeps every non-admin URL that remains a code protocol", () => {
    expect(ROUTE_TABLE.some((route) => route.path === "/login")).toBe(true);
    expect(ROUTE_TABLE.some((route) => route.path === "/signup")).toBe(true);
    expect(ROUTE_TABLE.some((route) => route.path === "/account/security")).toBe(true);
  });
});

describe("non-admin route matching", () => {
  it.each([
    ["/account/communication-preferences", "account_communication_preferences"],
    ["/account/security/sessions", "account_security"],
    ["/f", "form_page"],
    ["/f/spring-form", "form_page"],
    ["/login", "login"],
    ["/auth/callback", "login"],
    ["/signup", "signup"],
  ])("maps %s to %s", (pathname, template) => {
    expect(isPlatformPath(pathname)).toBe(true);
    expect(platformTemplateFromPath(pathname)).toBe(template);
  });

  it("has no static admin template fallback", () => {
    expect(isAdminCandidatePath("/admin/routes")).toBe(true);
    expect(isPlatformPath("/admin/routes")).toBe(true);
    expect(platformTemplateFromPath("/admin/routes")).toBeNull();
    expect(platformTemplateFromPath("/admin")).toBeNull();
    expect(platformTemplateFromPath("/admin/platform")).toBeNull();
    expect(resolveRoute("/admin/routes")).toEqual({ kind: "admin", requiresAuth: true });
    expect(resolveRoute("/admin/unknown/thing")).toEqual({ kind: "admin", requiresAuth: true });
    // Old startsWith("/admin") / startsWith("/account") fallbacks are gone.
    expect(isAdminCandidatePath("/adminif")).toBe(false);
    expect(isPlatformPath("/adminif")).toBe(false);
    expect(platformTemplateFromPath("/adminif")).toBeNull();
    expect(platformTemplateFromPath("/accounting")).toBeNull();
    expect(platformTemplateFromPath("/account")).toBeNull();
    expect(resolveRoute("/account")).toEqual({ kind: "storefront" });
  });

  it("treats non-prefix routes as exact", () => {
    expect(isPlatformPath("/login/extra")).toBe(false);
    expect(isPlatformPath("/auth/callback/extra")).toBe(false);
    expect(resolveRoute("/login/extra")).toEqual({ kind: "storefront" });
  });

  it("keeps public URLs public and protocol/account pages signed-in", () => {
    expect(requiresAuthPath("/f/spring-form")).toBe(false);
    expect(requiresAuthPath("/login")).toBe(false);
    expect(requiresAuthPath("/auth/callback")).toBe(false);
    expect(requiresAuthPath("/admin/routes")).toBe(true);
    expect(requiresAuthPath("/account/notifications")).toBe(true);
    expect(requiresAuthPath("/checkout")).toBe(false);
  });

  it("resolves platform and storefront routes", () => {
    expect(resolveRoute("/login")).toEqual({
      kind: "platform",
      template: "login",
      requiresAuth: false,
    });
    expect(resolveRoute("/checkout")).toEqual({ kind: "storefront" });
  });

  it("highlights account nav items only for non-admin static routes", () => {
    expect(adminActiveNavFromPath("/account/security")).toBe("account_security");
    expect(adminActiveNavFromPath("/account/notifications")).toBe("account_notifications");
    expect(adminActiveNavFromPath("/admin/settings/sessions")).toBe("");
    expect(adminActiveNavFromPath("/f/spring-form")).toBe("");
    expect(adminActiveNavFromPath("/checkout")).toBe("");
  });

  it("classifies login template", () => {
    expect(isLoginTemplate("login")).toBe(true);
    expect(isLoginTemplate("admin_login")).toBe(false);
  });
});
