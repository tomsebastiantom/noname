import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { readCsrfCookie, SESSION_CSRF_COOKIE_NAME } from "@noname/auth/session-cookie";

/**
 * Drift guard: the readable CSRF companion cookie name and its reader have one home —
 * `packages/auth/src/session/browser-cookie.ts`, exposed as `@noname/auth/session-cookie` and consumed by the
 * codec, client and extensions. No production source under those three packages may spell the cookie name again.
 */
const ROOTS = ["packages/auth/src", "packages/client/src", "packages/extensions/src"];
const HOME = "packages/auth/src/session/browser-cookie.ts";

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full.replaceAll("\\", "/"));
    }
  }
  return out;
}

describe("CSRF cookie name single home", () => {
  it("spells the CSRF companion cookie literal only in the shared browser-safe module", () => {
    const literal = `"${SESSION_CSRF_COOKIE_NAME}"`;
    const offenders: string[] = [];
    for (const root of ROOTS) {
      for (const file of sourceFiles(root)) {
        if (file === HOME) continue;
        const source = readFileSync(file, "utf8");
        if (source.includes(SESSION_CSRF_COOKIE_NAME)) {
          offenders.push(`${relative(process.cwd(), file).replaceAll("\\", "/")}`);
        }
      }
    }
    expect(offenders).toEqual([]);
    expect(readFileSync(HOME, "utf8")).toContain(literal);
    expect(SESSION_CSRF_COOKIE_NAME).toBe("__Host-nn_csrf");
  });

  it("reads the companion value through the shared dependency-free reader", () => {
    expect(readCsrfCookie(`${SESSION_CSRF_COOKIE_NAME}=token-1; other=1`)).toBe("token-1");
    expect(readCsrfCookie("other=1")).toBeNull();
    expect(readCsrfCookie(`${SESSION_CSRF_COOKIE_NAME}=%E0%A4%A`)).toBeNull();
  });
});
