import { describe, expect, it } from "vitest";
import {
  enrichFrontendErrorMeta,
  errorIssueTitle,
  errorRouteFromUrl,
  frontendErrorIdentity,
  normalizeErrorMessage,
  sanitizeErrorUrl,
  topErrorFrame,
} from "./error-issues";

describe("frontend error issue identity", () => {
  it("normalizes volatile values in the route, message and top frame", () => {
    const first = frontendErrorIdentity({
      type: "unhandled",
      url: "https://shop.example/orders/123?token=first#frag",
      message:
        "Order 42 failed for jane@example.com (request 550e8400-e29b-41d4-a716-446655440000)",
      stack:
        "Error: failed\n    at submitOrder (https://shop.example/assets/main.js:14:22)\n    at handler (main.js:3:1)",
    });
    const second = frontendErrorIdentity({
      type: "unhandled",
      url: "https://shop.example/orders/987?token=second",
      message:
        "Order 98 failed for john@example.com (request 550e8400-e29b-41d4-a716-446655440001)",
      stack: "Error: failed\n    at submitOrder (https://shop.example/assets/main.js:99:7)",
    });

    expect(first.route).toBe("/orders/:id");
    expect(first.normalizedMessage).toContain("<email>");
    expect(first.normalizedMessage).toContain("<uuid>");
    expect(first.topFrame).not.toMatch(/:\d+:\d+/);
    expect(first.issueFingerprint).toHaveLength(64);
    expect(second.issueFingerprint).toBe(first.issueFingerprint);
  });

  it("keeps different routes, error types and frames in separate issues", () => {
    const base = {
      type: "unhandled",
      url: "https://shop.example/checkout",
      message: "Payment failed",
      stack: "Error: failed\n    at submitOrder (main.js:10:2)",
    };
    const route = frontendErrorIdentity({ ...base, url: "https://shop.example/cart" });
    const type = frontendErrorIdentity({ ...base, type: "manual" });
    const frame = frontendErrorIdentity({
      ...base,
      stack: "Error: failed\n    at renderCart (main.js:10:2)",
    });
    const fingerprint = frontendErrorIdentity(base).issueFingerprint;

    expect(route.issueFingerprint).not.toBe(fingerprint);
    expect(type.issueFingerprint).not.toBe(fingerprint);
    expect(frame.issueFingerprint).not.toBe(fingerprint);
  });

  it("strips query strings and userinfo from retained error URLs", () => {
    expect(errorRouteFromUrl("https://shop.example/orders/123?token=secret")).toBe("/orders/:id");
    expect(sanitizeErrorUrl("https://user:pass@shop.example/checkout?token=secret#done")).toBe(
      "https://shop.example/checkout",
    );
    expect(sanitizeErrorUrl("/checkout?token=secret")).toBe("/checkout");
    expect(normalizeErrorMessage("Timeout after 5000ms on req_abcdef0123456789")).toBe(
      "Timeout after <n>ms on req_<hex>",
    );
    expect(topErrorFrame("Error: x\n at f (http://x/main.js:3:4)")).not.toContain(":3:4");
  });

  it("overwrites any client-supplied issue identity before storage", () => {
    const meta = enrichFrontendErrorMeta({
      type: "console",
      message: "Boom 123",
      url: "/cart/123?token=secret",
      stack: "Error: Boom\n at boom (/main.js:1:1)",
      issueFingerprint: "attacker-controlled",
    });

    expect(meta.issueFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(meta.issueFingerprint).not.toBe("attacker-controlled");
    expect(meta.url).toBe("/cart/123");
    expect(meta.errorRoute).toBe("/cart/:id");
    expect(errorIssueTitle(meta)).toBe("Boom 123");
  });
});
