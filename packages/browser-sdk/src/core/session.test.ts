import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrCreateSession, touchSession } from "./session";

/**
 * BSDK-10: with `sessionStorage` blocked (private mode), the module fell through to "create a new session", so every
 * call returned a different id and every event was attributed to a new session — the joins the analytics exist for were
 * reset per event.
 */
function storage(behaviour: "works" | "throws"): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => {
      if (behaviour === "throws") throw new Error("storage blocked");
      return data.get(key) ?? null;
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => void data.delete(key),
    setItem: (key: string, value: string) => {
      if (behaviour === "throws") throw new Error("storage blocked");
      data.set(key, value);
    },
  };
}

describe("session id", () => {
  beforeEach(() => {
    vi.stubGlobal("crypto", { randomUUID: () => `id-${Math.random().toString(16).slice(2)}` });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reuses one id when storage works", () => {
    vi.stubGlobal("sessionStorage", storage("works"));

    const first = getOrCreateSession();
    const second = getOrCreateSession();

    expect(second.id).toBe(first.id);
  });

  it("keeps one id in memory when storage is blocked", () => {
    vi.stubGlobal("sessionStorage", storage("throws"));

    const first = getOrCreateSession();
    const second = getOrCreateSession();

    // The old behaviour returned a fresh id each call, which silently split the session per event.
    expect(second.id).toBe(first.id);
  });

  it("does not let a blocked write change the id the caller already holds", () => {
    vi.stubGlobal("sessionStorage", storage("throws"));

    const session = getOrCreateSession();
    touchSession(session);

    expect(getOrCreateSession().id).toBe(session.id);
  });
});
