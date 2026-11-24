import { describe, expect, it } from "vitest";
import { type BreakerStore, createBreaker } from "./breaker";

function memoryStore(): BreakerStore & { values: Map<string, number> } {
  const values = new Map<string, number>();
  return {
    values,
    async increment(key) {
      const next = (values.get(key) ?? 0) + 1;
      values.set(key, next);
      return next;
    },
    async read(key) {
      return values.get(key) ?? 0;
    },
    async clear(key) {
      values.delete(key);
    },
  };
}

describe("provider breaker", () => {
  it("stays closed below the threshold", async () => {
    const breaker = createBreaker({ store: memoryStore(), threshold: 3 });
    await breaker.recordFailure("org-1", "resend");
    await breaker.recordFailure("org-1", "resend");
    await expect(breaker.isOpen("org-1", "resend")).resolves.toBe(false);
  });

  it("opens after the threshold and closes again on reset", async () => {
    const breaker = createBreaker({ store: memoryStore(), threshold: 2 });
    await breaker.recordFailure("org-1", "resend");
    await breaker.recordFailure("org-1", "resend");
    await expect(breaker.isOpen("org-1", "resend")).resolves.toBe(true);

    await breaker.reset("org-1", "resend");
    await expect(breaker.isOpen("org-1", "resend")).resolves.toBe(false);
  });

  it("scopes breakers per tenant and provider", async () => {
    const breaker = createBreaker({ store: memoryStore(), threshold: 1 });
    await breaker.recordFailure("org-1", "resend");
    await expect(breaker.isOpen("org-1", "resend")).resolves.toBe(true);
    await expect(breaker.isOpen("org-2", "resend")).resolves.toBe(false);
    await expect(breaker.isOpen("org-1", "ses")).resolves.toBe(false);
  });

  it("fails open when the store is unavailable", async () => {
    const broken: BreakerStore = {
      async increment() {
        throw new Error("redis down");
      },
      async read() {
        throw new Error("redis down");
      },
      async clear() {
        throw new Error("redis down");
      },
    };
    const breaker = createBreaker({ store: broken });
    await expect(breaker.isOpen("org-1", "resend")).resolves.toBe(false);
    await expect(breaker.recordFailure("org-1", "resend")).resolves.toBeUndefined();
  });
});
