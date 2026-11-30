import { describe, expect, it, vi } from "vitest";
import { ensure } from "./ensure";

/**
 * SEED-05: eleven hand-rolled find-or-create helpers, each matching on something different, so identical-looking steps
 * had different idempotence. The primitive declares the identity, the comparer and the publish policy once.
 */
describe("ensure", () => {
  const row = (key: string) => ({ name: key });

  it("creates when the identity is absent, then publishes", async () => {
    const create = vi.fn(async () => undefined);
    const publish = vi.fn(async () => undefined);

    const result = await ensure({
      label: "content type",
      key: "notification_email",
      list: async () => [],
      identify: (value: { name: string }) => value.name,
      create,
      publish,
      log: () => undefined,
    });

    expect(result.outcome).toBe("created");
    expect(create).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("leaves an existing row alone when the comparer says it is current", async () => {
    const create = vi.fn(async () => undefined);
    const update = vi.fn(async () => undefined);

    const result = await ensure({
      label: "content type",
      key: "notification_email",
      list: async () => [row("notification_email")],
      identify: (value: { name: string }) => value.name,
      needsUpdate: () => false,
      create,
      update,
      log: () => undefined,
    });

    expect(result.outcome).toBe("unchanged");
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("rewrites when the comparer says the definition drifted", async () => {
    const update = vi.fn(async () => undefined);
    const publish = vi.fn(async () => undefined);

    const result = await ensure({
      label: "content type",
      key: "notification_email",
      list: async () => [row("notification_email")],
      identify: (value: { name: string }) => value.name,
      needsUpdate: () => true,
      create: async () => undefined,
      update,
      publish,
      log: () => undefined,
    });

    expect(result.outcome).toBe("updated");
    expect(update).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("refuses an ambiguous identity instead of taking the first match", async () => {
    const create = vi.fn(async () => undefined);

    await expect(
      ensure({
        label: "template",
        key: "agent-task-complete",
        list: async () => [row("agent-task-complete"), row("agent-task-complete")],
        identify: (value: { name: string }) => value.name,
        create,
        log: () => undefined,
      }),
    ).rejects.toThrow(/matches 2/);

    // Silently picking one is how the helpers disagreed about which row was "the" resource.
    expect(create).not.toHaveBeenCalled();
  });

  it("treats a row whose identity is null as a different resource", async () => {
    const create = vi.fn(async () => undefined);

    const result = await ensure({
      label: "page",
      key: "welcome",
      list: async () => [{ name: null }],
      identify: (value: { name: string | null }) => value.name,
      create,
      log: () => undefined,
    });

    expect(result.outcome).toBe("created");
  });
});
