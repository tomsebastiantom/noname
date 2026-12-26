import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../../drizzle";
import {
  createAuthLockDatabase,
  DEFAULT_AUTH_LOCK_POOL_SIZE,
  resolveAuthLockPoolSize,
} from "./lock-pool";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AUTH_LOCK_POOL_SIZE", () => {
  it("defaults to 2 when unset or empty", () => {
    expect(DEFAULT_AUTH_LOCK_POOL_SIZE).toBe(2);
    expect(resolveAuthLockPoolSize({})).toBe(2);
    expect(resolveAuthLockPoolSize({ AUTH_LOCK_POOL_SIZE: "" })).toBe(2);
    expect(resolveAuthLockPoolSize({ AUTH_LOCK_POOL_SIZE: "   " })).toBe(2);
  });

  it("accepts a whole number at least 2", () => {
    expect(resolveAuthLockPoolSize({ AUTH_LOCK_POOL_SIZE: "3" })).toBe(3);
    expect(resolveAuthLockPoolSize({ AUTH_LOCK_POOL_SIZE: " 8 " })).toBe(8);
  });

  it("fails closed on a value below the minimum or not a whole number", () => {
    for (const raw of ["1", "0", "-2", "2.5", "two", "3x", "9007199254740993"]) {
      expect(() => resolveAuthLockPoolSize({ AUTH_LOCK_POOL_SIZE: raw })).toThrow(
        /AUTH_LOCK_POOL_SIZE must be an integer >= 2/,
      );
    }
  });
});

describe("auth lock pool creation", () => {
  it("passes the resolved size to the pool creator and logs what was chosen", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const created: Database = {} as Database;
    const create = vi.fn((_url: string, _maxConnections: number) => created);

    const db = createAuthLockDatabase("postgres://example/app", create, {
      AUTH_LOCK_POOL_SIZE: "3",
    });

    expect(db).toBe(created);
    expect(create).toHaveBeenCalledWith("postgres://example/app", 3);
    expect(info).toHaveBeenCalledWith("[auth] dedicated org-lock pool size 3");
  });

  it("does not create any pool when the configured size is invalid", () => {
    const create = vi.fn((_url: string, _maxConnections: number) => ({}) as Database);

    expect(() =>
      createAuthLockDatabase("postgres://example/app", create, {
        AUTH_LOCK_POOL_SIZE: "1",
      }),
    ).toThrow(/AUTH_LOCK_POOL_SIZE/);
    expect(create).not.toHaveBeenCalled();
  });
});
