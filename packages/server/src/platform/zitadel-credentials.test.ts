import { afterEach, describe, expect, it, vi } from "vitest";
import {
  zitadelAcceptableAudiences,
  zitadelAdminPat,
  zitadelAudienceOverride,
  zitadelProjectId,
} from "./zitadel-credentials";

/**
 * `SRV-ID-11`: one place reads ZITADEL credentials, and it says what "absent" means.
 *
 * Four call sites each trimmed the env themselves and disagreed about the empty case — an empty string, `undefined`, or a throw. These pin the
 * module's answers so the call sites can keep their own policy (fail closed, or accept no override) without parsing env.
 */
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("zitadel credentials", () => {
  it("returns null for a missing or blank admin PAT", () => {
    vi.stubEnv("ZITADEL_ADMIN_PAT", "");
    expect(zitadelAdminPat()).toBeNull();

    vi.stubEnv("ZITADEL_ADMIN_PAT", "   ");
    expect(zitadelAdminPat()).toBeNull();

    vi.stubEnv("ZITADEL_ADMIN_PAT", "  pat-value  ");
    expect(zitadelAdminPat()).toBe("pat-value");
  });

  it("returns null for a missing tenant project id", () => {
    vi.stubEnv("ZITADEL_PROJECT_ID", "");
    expect(zitadelProjectId()).toBeNull();

    vi.stubEnv("ZITADEL_PROJECT_ID", "proj-1");
    expect(zitadelProjectId()).toBe("proj-1");
  });

  it("lists the acceptable audiences without blanks, in one order", () => {
    vi.stubEnv("ZITADEL_CLIENT_ID", " client ");
    vi.stubEnv("ZITADEL_PROJECT_ID", "");
    vi.stubEnv("ZITADEL_PLATFORM_PROJECT_ID", "platform");

    expect(zitadelAcceptableAudiences()).toEqual(["client", "platform"]);
  });

  it("answers undefined for the audience override when nothing is configured", () => {
    vi.stubEnv("ZITADEL_CLIENT_ID", "");
    vi.stubEnv("ZITADEL_PROJECT_ID", "");
    vi.stubEnv("ZITADEL_PLATFORM_PROJECT_ID", "");

    expect(zitadelAudienceOverride()).toBeUndefined();
  });
});
