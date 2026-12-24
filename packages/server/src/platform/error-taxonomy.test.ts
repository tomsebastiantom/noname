import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ProviderSendError } from "../domains/notifications/adapters/provider-error";
import { ZitadelTokenError } from "../kernel/auth/zitadel-token";
import { DomainError } from "../kernel/errors/domain-error";

/**
 * SRV-C-05: one throw in four bypassed the error taxonomy, so a quarter of failures reached the client as
 * `500 {"error":"Internal server error"}` with no code. Two classes sat outside it entirely.
 */

function sourceFiles(dir: string, options: { exclude?: RegExp[] } = {}): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path, options));
      continue;
    }
    if (options.exclude?.some((pattern) => pattern.test(path))) continue;
    if (path.endsWith(".ts") && !path.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

describe("error taxonomy", () => {
  it("leaves no swallowed promise in production source", () => {
    // SRV-C-05: twelve `.catch(() => undefined)` sites made a failing sweep indistinguishable from one that never ran.
    const swallowPattern = /\.catch\(\(\) => undefined\)/;
    const offenders = sourceFiles("packages/server/src").filter((file) =>
      swallowPattern.test(readFileSync(file, "utf8")),
    );

    expect(offenders).toEqual([]);
  });

  it("keeps the IdP failure inside the taxonomy with the IdP's own status", () => {
    const rejected = new ZitadelTokenError("no", 403, "access_denied", "denied");
    const outage = new ZitadelTokenError("down", 502);

    expect(rejected).toBeInstanceOf(DomainError);
    expect(rejected.httpStatus).toBe(403);
    expect(rejected.code).toBe("access_denied");
    // An IdP outage is ours to report, not the caller's fault.
    expect(outage).toBeInstanceOf(DomainError);
    expect(outage.httpStatus).toBe(503);
    expect(outage.code).toBe("IDENTITY_UNAVAILABLE");
  });

  it("keeps the provider failure inside the taxonomy and still knows what is retryable", () => {
    const thrown = new ProviderSendError("smtp", 500, "boom");
    const noResponse = new ProviderSendError("smtp", null, "socket");

    expect(thrown).toBeInstanceOf(DomainError);
    expect(thrown.httpStatus).toBe(502);
    expect(thrown.code).toBe("PROVIDER_REJECTED");
    expect(thrown.retryable).toBe(true);
    expect(noResponse.retryable).toBe(true);
  });

  it("does not let the raw `throw new Error` count grow", () => {
    // A ratchet, not a goal: the 113 raw throws under `domains/` are the finding. New code must use the taxonomy,
    // and this number only ever goes down.
    // Test doubles are fixtures, not production code: their "not used" stubs are not the finding this ratchet tracks.
    const offenders = sourceFiles("packages/server/src", {
      // Test doubles/helpers come in both spellings (`*.test-helpers.ts` and `*.test-helper.ts`).
      exclude: [/test-helpers?\.ts$/, /test-storage\.ts$/],
    })
      .map((file) => ({
        file,
        count: (readFileSync(file, "utf8").match(/throw new Error\(/g) ?? []).length,
      }))
      .filter((entry) => entry.count > 0);

    const total = offenders.reduce((sum, entry) => sum + entry.count, 0);
    expect(total).toBeLessThanOrEqual(MAX_RAW_THROWS);
  });
});

/**
 * The recorded high-water mark (2026-11-30). Lower it when a domain is converted; never raise it for new code.
 */
const MAX_RAW_THROWS = 1;
