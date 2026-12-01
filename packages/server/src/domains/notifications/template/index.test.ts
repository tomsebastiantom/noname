import { describe, expect, it, vi } from "vitest";
import { readTriggerMap, resolveChannels, resolveTemplateId } from "./index";

/**
 * `SRV-CM-05` step 2: the trigger → template → channel policy, unit-tested.
 *
 * Channel resolution had no tests at all — it was reachable only through the send path, so "which channels does this trigger go out on?"
 * could only be answered by reading code. These pin the defaults and the mapping, including the settings shapes that must be ignored.
 */
const settings = (integrations: Record<string, unknown>) => ({
  get: vi.fn(async () => ({ integrations })),
});

describe("trigger → channel policy", () => {
  it("defaults to email when a trigger has no mapping", () => {
    expect(resolveChannels(undefined, "welcome")).toEqual(["email"]);
    expect(resolveChannels({}, "welcome")).toEqual(["email"]);
  });

  it("uses the mapped channels when the tenant configured them", () => {
    const integrations = { comms: { triggers: { welcome: { channels: ["email", "sms"] } } } };
    expect(resolveChannels(integrations, "welcome")).toEqual(["email", "sms"]);
  });

  it("falls back to email when the mapping is an empty list", () => {
    // An empty array is a half-finished settings edit, not an instruction to send on no channel.
    const integrations = { comms: { triggers: { welcome: { channels: [] } } } };
    expect(resolveChannels(integrations, "welcome")).toEqual(["email"]);
  });

  it("ignores malformed trigger maps instead of throwing", () => {
    expect(readTriggerMap({ comms: "nope" })).toEqual({});
    expect(readTriggerMap({ comms: { triggers: ["a"] } })).toEqual({});
    expect(resolveChannels({ comms: { triggers: ["a"] } }, "welcome")).toEqual(["email"]);
  });
});

describe("trigger → template policy", () => {
  it("uses the tenant's mapped template id", async () => {
    const deps = settings({ comms: { triggers: { welcome: { templateId: "tpl-custom" } } } });

    await expect(resolveTemplateId(deps, "org-1", "welcome")).resolves.toBe("tpl-custom");
    expect(deps.get).toHaveBeenCalledWith("org-1");
  });

  it("falls back to the trigger name when nothing is mapped", async () => {
    await expect(resolveTemplateId(settings({}), "org-1", "welcome")).resolves.toBe("welcome");
    await expect(resolveTemplateId(undefined, "org-1", "welcome")).resolves.toBe("welcome");
  });
});
