import { describe, expect, it, vi } from "vitest";
import {
  enrichFrontendErrorMeta,
  errorIssueTitle,
  errorRouteFromUrl,
  frontendErrorIdentity,
  normalizeErrorMessage,
  sanitizeErrorUrl,
  sanitizeErrorText,
  topErrorFrame,
} from "./error-issues";

describe("frontend error issue identity", () => {
  it("counts malformed URLs without logging their raw credentials or query", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const malformed = "http://user:pass@host:bad/path?token=secret";

    expect(errorRouteFromUrl(malformed)).toBeNull();
    expect(sanitizeErrorUrl(malformed)).toBeNull();
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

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

  it("normalizes UUID and opaque-id route segments but leaves words readable", () => {
    expect(errorRouteFromUrl("/admin/orders/550e8400-e29b-41d4-a716-446655440000")).toBe(
      "/admin/orders/:id",
    );
    expect(errorRouteFromUrl("/products/yoga-mat-123")).toBe("/products/yoga-mat-123");
    expect(errorRouteFromUrl("/checkout-v2")).toBe("/checkout-v2");
    expect(errorRouteFromUrl("/onboarding-step-3")).toBe("/onboarding-step-3");
    expect(errorRouteFromUrl("/orders/9f3A2b7C8d1E4f6G")).toBe("/orders/:id");
    expect(errorRouteFromUrl("/checkout")).toBe("/checkout");
  });

  it("picks the first application frame over framework frames", () => {
    expect(
      topErrorFrame(
        "Error: failed\n    at vendorFn (https://shop.example/vendor.js:1:2)\n    at submit (https://shop.example/assets/main.js:10:2)",
      ),
    ).toBe("at submit (https://shop.example/assets/main.js)");
  });

  it("scrubs tokens, emails, URL queries and sensitive values from error text", () => {
    const text = sanitizeErrorText(
      "token=abc123 jane@example.com Authorization: Bearer secret-token Bearer solo-token https://shop.example/checkout?token=url-secret#done eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
    );
    expect(text).toContain("token=<redacted>");
    expect(text).toContain("<email>");
    expect(text).toContain("Bearer <token>");
    expect(text).toContain("https://shop.example/checkout");
    expect(text).toContain("<token>");
    for (const secret of [
      "abc123",
      "jane@example.com",
      "secret-token",
      "url-secret",
      "eyJhbGciOiJIUzI1NiJ9",
    ]) {
      expect(text).not.toContain(secret);
    }
    const jsonText = sanitizeErrorText('{"token":"json-secret","email":"json@example.com"}');
    expect(jsonText).not.toContain("json-secret");
    expect(jsonText).not.toContain("json@example.com");
  });

  it("sanitizes stored message, stack, tags and breadcrumbs", () => {
    const meta = enrichFrontendErrorMeta({
      type: "unhandled",
      message: "Failed with token=abc123 for jane@example.com",
      stack: "Error: failed\n at submit (https://shop.example/main.js?token=stack-secret:12:3)",
      url: "/checkout?token=url-secret",
      tags: {
        auth: "Bearer tag-secret",
        email: "jane@example.com",
        token: "tag-token",
        password: "tag-password",
        apiKey: "tag-api-key",
      },
      breadcrumbs: [
        {
          message: "Clicked with token=crumb-secret",
          data: { email: "jane@example.com", token: "crumb-token", cookie: "sid=crumb" },
          timestamp: 1,
        },
      ],
    });
    const serialized = JSON.stringify(meta);
    for (const secret of [
      "abc123",
      "jane@example.com",
      "stack-secret",
      "url-secret",
      "tag-secret",
      "crumb-secret",
      "tag-token",
      "tag-password",
      "tag-api-key",
      "crumb-token",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain('"token":"<redacted>"');
    expect(serialized).toContain('"password":"<redacted>"');
    expect(serialized).toContain('"cookie":"<redacted>"');
    expect(meta.message).toBe("Failed with token=<redacted> for <email>");
    expect(errorIssueTitle(meta)).toBe("Failed with token=<redacted> for <email>");
  });

  it("overwrites identity even when a report has no display fields", () => {
    const meta = enrichFrontendErrorMeta({
      type: "unhandled",
      issueFingerprint: "a".repeat(64),
      errorRoute: "/spoofed",
    });
    expect(meta.issueFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(meta.issueFingerprint).not.toBe("a".repeat(64));
    expect(meta.errorRoute).toBeNull();
  });
});
