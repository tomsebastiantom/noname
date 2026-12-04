import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * `SRV-ID-05`, second half: identity and authorization are two ports and two services, not one wide surface.
 *
 * These assertions pin the seam the split created. They are structural on purpose — the behaviour of each method
 * is covered by the existing suites, so what is left to guard is that the two services never grow into each other
 * again: no import in either direction, no method name shared by the two ports, and the identity port no longer
 * living in the kernel.
 */
function source(name: string): string {
  return readFileSync(new URL(name, import.meta.url), "utf8");
}

function importSpecifiers(text: string): string[] {
  return [...text.matchAll(/from "([^"]+)"/g)].map((match) => match[1] as string);
}

function interfaceBody(text: string, name: string): string {
  const marker = `export interface ${name} {`;
  const start = text.indexOf(marker);
  expect(start, `${name} is declared in ports.ts`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + marker.length);
  const end = rest.indexOf("\n}\n");
  return end === -1 ? rest : rest.slice(0, end);
}

/** Method names are indented exactly two spaces; nested object-type members are deeper, comments start with `/`. */
function methodNames(body: string): string[] {
  return [...body.matchAll(/^ {2}(\w+)\(/gm)].map((match) => match[1] as string);
}

describe("identity and authorization are separate services", () => {
  it("neither service imports the other", () => {
    const identityImports = importSpecifiers(source("./identity-service.ts"));
    expect(identityImports).not.toContain("./authorization-service");
    expect(identityImports.some((specifier) => specifier.startsWith("./scope/"))).toBe(false);

    const authorizationImports = importSpecifiers(source("./authorization-service.ts"));
    expect(authorizationImports).not.toContain("./identity-service");
    // Authorization must not reach an identity provider: the IdP is the identity half's adapter.
    expect(authorizationImports.some((specifier) => specifier.includes("adapters/zitadel"))).toBe(
      false,
    );
  });

  it("the two ports share no method name", () => {
    const ports = source("./ports.ts");
    const identity = methodNames(interfaceBody(ports, "IdentityService"));
    const authorization = methodNames(interfaceBody(ports, "AuthorizationService"));

    expect(identity.length).toBeGreaterThan(0);
    expect(authorization.length).toBeGreaterThan(0);
    expect(identity.filter((name) => authorization.includes(name))).toEqual([]);
  });

  it("the permission projection belongs to authorization, not identity", () => {
    const ports = source("./ports.ts");
    const identity = methodNames(interfaceBody(ports, "IdentityService"));
    const authorization = methodNames(interfaceBody(ports, "AuthorizationService"));

    expect(identity).toContain("login");
    expect(authorization).toContain("projectSessionAuthority");
    expect(identity).not.toContain("projectSessionAuthority");
    // The identity session type carries identity facts only; roles/permissions are the projection's answer.
    const sessionStatus = interfaceBody(ports, "IdentitySessionStatus");
    expect(sessionStatus).not.toMatch(/\broles\??:/);
    expect(sessionStatus).not.toMatch(/\bpermissions\??:/);
  });

  it("the kernel keeps only the shared authorization port", () => {
    const kernel = source("../../kernel/auth/ports.ts");

    expect(kernel).toMatch(/export interface AuthorizationPort \{/);
    // Identity is domain-internal: its port and value types must not drift back into the kernel.
    expect(kernel).not.toMatch(/export interface AuthService/);
    expect(kernel).not.toMatch(/export interface IdentityService/);
    expect(kernel).not.toMatch(/export interface AuthConfig\b/);
  });
});
