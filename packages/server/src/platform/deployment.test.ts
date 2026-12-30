import { describe, expect, it } from "vitest";
import { serverEnvironment, serverRelease } from "./deployment";

describe("server-owned deployment metadata", () => {
  it("uses DEPLOYMENT_RELEASE and defaults to dev when it is absent", () => {
    expect(serverRelease({ DEPLOYMENT_RELEASE: "v2026.12.30-2" } as NodeJS.ProcessEnv)).toBe(
      "v2026.12.30-2",
    );
    expect(serverRelease({} as NodeJS.ProcessEnv)).toBe("dev");
    expect(serverRelease({ DEPLOYMENT_RELEASE: "   " } as NodeJS.ProcessEnv)).toBe("dev");
  });

  it("uses NODE_ENV and falls back to development", () => {
    expect(serverEnvironment({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBe("production");
    expect(serverEnvironment({} as NodeJS.ProcessEnv)).toBe("development");
  });
});
