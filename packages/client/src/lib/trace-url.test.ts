import { describe, expect, it } from "vitest";
import { traceUrlFrom } from "./trace-url";

/**
 * A trace link is deployment configuration, not a laptop address.
 *
 * The rule that matters: **no link when nothing is configured** — a shipped bundle must not offer "open in Jaeger"
 * pointing at `localhost:16686`, which is what it did before `JAEGER_UI_URL` existed.
 */
describe("traceUrlFrom", () => {
  it("builds a Jaeger trace URL from the configured base", () => {
    expect(traceUrlFrom("https://jaeger.example.com", "abc123")).toBe(
      "https://jaeger.example.com/trace/abc123",
    );
  });

  it("tolerates a trailing slash and encodes the id", () => {
    expect(traceUrlFrom("https://jaeger.example.com/", "a b")).toBe(
      "https://jaeger.example.com/trace/a%20b",
    );
  });

  it("returns null when the base is not configured — the link is then not rendered", () => {
    expect(traceUrlFrom("", "abc123")).toBeNull();
    expect(traceUrlFrom("   ", "abc123")).toBeNull();
    expect(traceUrlFrom(undefined, "abc123")).toBeNull();
  });

  it("returns null without a trace id", () => {
    expect(traceUrlFrom("https://jaeger.example.com", "")).toBeNull();
    expect(traceUrlFrom("https://jaeger.example.com", null)).toBeNull();
  });
});
