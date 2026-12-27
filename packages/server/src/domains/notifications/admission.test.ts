import { describe, expect, it } from "vitest";
import { type Counter, createAdmission } from "./admission";

function memoryCounter() {
  const values = new Map<string, number>();
  const counter: Counter = {
    async increment(key) {
      const next = (values.get(key) ?? 0) + 1;
      values.set(key, next);
      return next;
    },
  };
  return counter;
}

describe("admission control", () => {
  it("admits up to the per-tenant limit and then delays", async () => {
    const admit = createAdmission({
      counter: memoryCounter(),
      limits: { txPerWindow: 3 },
      now: () => 0,
    });

    await expect(admit("org-1", "tx")).resolves.toEqual({ ok: true });
    await expect(admit("org-1", "tx")).resolves.toEqual({ ok: true });
    await expect(admit("org-1", "tx")).resolves.toEqual({ ok: true });

    const denied = await admit("org-1", "tx");
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.retryAfterMs).toBeGreaterThan(0);
  });

  it("keeps tenants independent", async () => {
    const admit = createAdmission({
      counter: memoryCounter(),
      limits: { txPerWindow: 1 },
      now: () => 0,
    });
    await expect(admit("org-1", "tx")).resolves.toEqual({ ok: true });
    await expect(admit("org-2", "tx")).resolves.toEqual({ ok: true });
    await expect(admit("org-1", "tx")).resolves.toMatchObject({ ok: false });
  });

  it("gives bulk a smaller share than transactional", async () => {
    const admit = createAdmission({
      counter: memoryCounter(),
      limits: { txPerWindow: 5, bulkPerWindow: 2 },
      now: () => 0,
    });
    await expect(admit("org-1", "bulk")).resolves.toEqual({ ok: true });
    await expect(admit("org-1", "bulk")).resolves.toEqual({ ok: true });
    await expect(admit("org-1", "bulk")).resolves.toMatchObject({ ok: false });
    // A broadcast hitting its cap must not consume the transactional budget.
    await expect(admit("org-1", "tx")).resolves.toEqual({ ok: true });
  });

  it("resets in the next window", async () => {
    let clock = 0;
    const admit = createAdmission({
      counter: memoryCounter(),
      limits: { txPerWindow: 1, windowMs: 1000 },
      now: () => clock,
    });
    await expect(admit("org-1", "tx")).resolves.toEqual({ ok: true });
    await expect(admit("org-1", "tx")).resolves.toMatchObject({ ok: false });
    clock = 1000;
    await expect(admit("org-1", "tx")).resolves.toEqual({ ok: true });
  });

  it("fails open when the counter is unavailable", async () => {
    const admit = createAdmission({
      counter: {
        async increment() {
          throw new Error("redis down");
        },
      },
    });
    await expect(admit("org-1", "tx")).resolves.toEqual({ ok: true });
  });
});
