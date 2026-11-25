import { describe, expect, it } from "vitest";
import type { Counter } from "./admission";
import { createFatigueCap } from "./fatigue";

function memoryCounter(): Counter & { values: Map<string, number> } {
  const values = new Map<string, number>();
  return {
    values,
    async increment(key) {
      const next = (values.get(key) ?? 0) + 1;
      values.set(key, next);
      return next;
    },
  };
}

const base = { orgId: "org-1", contactId: "c1", category: "marketing" };
const day = new Date("2026-11-25T12:00:00Z");

describe("frequency cap", () => {
  it("allows up to the limit and refuses after it", async () => {
    const cap = createFatigueCap({ counter: memoryCounter(), limit: 3 });

    for (let i = 1; i <= 3; i += 1) {
      await expect(cap({ ...base, now: day })).resolves.toEqual({
        allowed: true,
        count: i,
        limit: 3,
      });
    }
    await expect(cap({ ...base, now: day })).resolves.toEqual({
      allowed: false,
      count: 4,
      limit: 3,
    });
  });

  it("counts each person separately", async () => {
    const cap = createFatigueCap({ counter: memoryCounter(), limit: 1 });
    await expect(cap({ ...base, now: day })).resolves.toMatchObject({ allowed: true });
    await expect(cap({ ...base, contactId: "c2", now: day })).resolves.toMatchObject({
      allowed: true,
    });
    await expect(cap({ ...base, now: day })).resolves.toMatchObject({ allowed: false });
  });

  it("counts each category separately, so marketing cannot burn a service budget", async () => {
    const cap = createFatigueCap({ counter: memoryCounter(), limit: 1 });
    await expect(cap({ ...base, now: day })).resolves.toMatchObject({ allowed: true });
    await expect(cap({ ...base, category: "service", now: day })).resolves.toMatchObject({
      allowed: true,
    });
  });

  it("resets on the next day", async () => {
    const cap = createFatigueCap({ counter: memoryCounter(), limit: 1 });
    await expect(cap({ ...base, now: day })).resolves.toMatchObject({ allowed: true });
    await expect(cap({ ...base, now: new Date("2026-11-26T00:00:01Z") })).resolves.toMatchObject({
      allowed: true,
    });
  });

  it("fails open when the counter is unavailable", async () => {
    const cap = createFatigueCap({
      counter: {
        async increment() {
          throw new Error("redis down");
        },
      },
      limit: 1,
    });
    await expect(cap({ ...base, now: day })).resolves.toMatchObject({ allowed: true });
  });
});
