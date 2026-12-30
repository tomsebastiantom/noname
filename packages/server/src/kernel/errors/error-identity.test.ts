import { describe, expect, it, vi } from "vitest";
import {
  errorIdentity,
  errorIssueTitle,
  errorRouteFromUrl,
  normalizeErrorMessage,
  normalizeErrorRoute,
  sanitizeErrorOccurrence,
  sanitizeErrorRecord,
  sanitizeErrorText,
  sanitizeErrorUrl,
  topErrorFrame,
} from "./error-identity";

describe("server-owned error identity", () => {
  it("counts malformed URLs without logging their raw credentials or query", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const malformed = "http://user:pass@host:bad/path?token=secret";

    expect(errorRouteFromUrl(malformed)).toBeNull();
    expect(sanitizeErrorUrl(malformed)).toBeNull();
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("normalizes volatile values in route, message and top frame", () => {
    const first = sanitizeErrorOccurrence({
      service: "web",
      type: "unhandled",
      url: "https://shop.example/orders/123?token=first#frag",
      message:
        "Order 42 failed for jane@example.com (request 550e8400-e29b-41d4-a716-446655440000)",
      stack:
        "Error: failed\n    at submitOrder (https://shop.example/assets/main.js:14:22)\n    at handler (main.js:3:1)",
    });
    const second = sanitizeErrorOccurrence({
      service: "web",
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

  it("includes service in the fingerprint and keeps different services separate", () => {
    const base = {
      type: "Error",
      route: "/checkout",
      message: "Payment failed",
      stack: "Error: failed\n    at submitOrder (main.js:10:2)",
    };
    const web = errorIdentity({ ...base, service: "web" });
    const api = errorIdentity({ ...base, service: "api" });
    expect(web.issueFingerprint).not.toBe(api.issueFingerprint);

    const worker = errorIdentity({
      ...base,
      service: "worker",
      route: "job:billing/charge",
    });
    expect(worker.issueFingerprint).not.toBe(api.issueFingerprint);
  });

  it("uses a stable worker route job:<queue>/<jobName> across job instances", () => {
    const identity = errorIdentity({
      service: "worker",
      type: "Error",
      route: "job:email/send",
      message: "SMTP timeout 1234",
      stack: "Error: timeout\n at send (/worker.js:4:2)",
    });
    expect(identity.route).toBe("job:email/send");
    expect(normalizeErrorRoute("job:email/send")).toBe("job:email/send");
    expect(
      errorIdentity({
        service: "worker",
        type: "Error",
        route: "job:email/send",
        message: "SMTP timeout 9876",
        stack: "Error: timeout\n at send (/worker.js:99:7)",
      }).issueFingerprint,
    ).toBe(identity.issueFingerprint);
    expect(identity.issueFingerprint).not.toBe(
      errorIdentity({
        service: "worker",
        type: "Error",
        route: "job:email/send-receipt",
        message: "SMTP timeout 1234",
        stack: "Error: timeout\n at send (/worker.js:4:2)",
      }).issueFingerprint,
    );
  });

  it("keeps different routes, error types and frames in separate issues", () => {
    const base = {
      service: "web",
      type: "unhandled",
      url: "https://shop.example/checkout",
      message: "Payment failed",
      stack: "Error: failed\n    at submitOrder (main.js:10:2)",
    };
    const route = sanitizeErrorOccurrence({ ...base, url: "https://shop.example/cart" });
    const type = sanitizeErrorOccurrence({ ...base, type: "manual" });
    const frame = sanitizeErrorOccurrence({
      ...base,
      stack: "Error: failed\n    at renderCart (main.js:10:2)",
    });
    const fingerprint = sanitizeErrorOccurrence(base).issueFingerprint;

    expect(route.issueFingerprint).not.toBe(fingerprint);
    expect(type.issueFingerprint).not.toBe(fingerprint);
    expect(frame.issueFingerprint).not.toBe(fingerprint);
  });

  it("normalizes HTTP method routes but leaves readable static segments", () => {
    expect(normalizeErrorRoute("POST /api/orders/550e8400-e29b-41d4-a716-446655440000")).toBe(
      "POST /api/orders/:id",
    );
    expect(errorRouteFromUrl("https://shop.example/orders/123?token=secret")).toBe("/orders/:id");
    expect(sanitizeErrorUrl("https://user:pass@shop.example/checkout?token=secret#done")).toBe(
      "https://shop.example/checkout",
    );
    expect(sanitizeErrorUrl("/checkout?token=secret")).toBe("/checkout");
    expect(normalizeErrorMessage("Timeout after 5000ms on req_abcdef0123456789")).toBe(
      "Timeout after <n>ms on req_<hex>",
    );
    expect(topErrorFrame("Error: x\n at f (http://x/main.js:3:4)")).not.toContain(":3:4");
    expect(errorRouteFromUrl("/products/yoga-mat-123")).toBe("/products/yoga-mat-123");
    expect(errorRouteFromUrl("/checkout-v2")).toBe("/checkout-v2");
  });

  it("overwrites any client-supplied identity and ignores service/type spoofing", () => {
    const spoofed = {
      service: "web",
      type: "console",
      message: "Boom 123",
      url: "/cart/123?token=secret",
      stack: "Error: Boom\n at boom (/main.js:1:1)",
      issueFingerprint: "attacker-controlled",
      issueId: "attacker-controlled",
    } as unknown as Parameters<typeof sanitizeErrorOccurrence>[0];
    const sanitized = sanitizeErrorOccurrence(spoofed);
    expect(sanitized.issueFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(sanitized.issueFingerprint).not.toBe("attacker-controlled");
    expect(sanitized.url).toBe("/cart/123");
    expect(sanitized.route).toBe("/cart/:id");
    expect(sanitized.service).toBe("web");
    expect(errorIssueTitle({ message: sanitized.message, route: sanitized.route })).toBe(
      "Boom 123",
    );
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

  it("sanitizes the unified occurrence message, stack, tags, breadcrumbs and URL", () => {
    const occurrence = sanitizeErrorOccurrence({
      service: "web",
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
    const serialized = JSON.stringify(occurrence);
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
    expect(occurrence.message).toBe("Failed with token=<redacted> for <email>");
    expect(errorIssueTitle({ message: occurrence.message })).toBe(
      "Failed with token=<redacted> for <email>",
    );
  });

  it("sanitizes generic metadata records used by the stored occurrence shape", () => {
    expect(sanitizeErrorRecord({ token: "a", nested: { password: "b", email: "c@d.ef" } })).toEqual(
      {
        token: "<redacted>",
        nested: { password: "<redacted>", email: "<email>" },
      },
    );
  });
});
