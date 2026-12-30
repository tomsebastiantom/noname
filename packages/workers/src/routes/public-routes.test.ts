import { describe, expect, it } from "vitest";
import { isPublicRoute } from "./route-manifest";

describe("edge public routes", () => {
  it("allows anonymous analytics ingest POST", () => {
    expect(isPublicRoute("POST", "/api/analytics/track")).toBe(true);
    expect(isPublicRoute("POST", "/api/analytics/error")).toBe(true);
    expect(isPublicRoute("POST", "/api/analytics/replay")).toBe(true);
    expect(isPublicRoute("POST", "/api/analytics/spans")).toBe(true);
  });

  it("allows anonymous flags evaluate and stream", () => {
    expect(isPublicRoute("POST", "/api/flags/evaluate")).toBe(true);
    expect(isPublicRoute("GET", "/api/flags/stream")).toBe(true);
  });

  it("allows anonymous flag metadata but keeps admin list authed", () => {
    expect(isPublicRoute("GET", "/api/flags/public")).toBe(true);
    expect(isPublicRoute("GET", "/api/flags")).toBe(false);
  });

  it("allows anonymous flag SSE ticket minting", () => {
    expect(isPublicRoute("POST", "/api/flags/stream/ticket")).toBe(true);
    expect(isPublicRoute("POST", "/api/flags/stream/ticket/extra")).toBe(false);
  });

  it("still requires JWT for analytics reads", () => {
    expect(isPublicRoute("GET", "/api/analytics/events")).toBe(false);
    expect(isPublicRoute("POST", "/api/analytics/segment-events")).toBe(false);
  });

  it("allows edge schema GET without JWT", () => {
    expect(isPublicRoute("GET", "/api/edge/schema/yogastore")).toBe(true);
  });

  it("allows comms provider webhooks POST without JWT", () => {
    for (const provider of [
      "resend",
      "ses",
      "sendgrid",
      "mailgun",
      "postmark",
      "brevo",
      "twilio",
    ]) {
      expect(isPublicRoute("POST", `/api/notifications/webhooks/${provider}`)).toBe(true);
    }
  });

  it("allows a review link, its status and its approval without JWT", () => {
    expect(isPublicRoute("GET", "/api/preview/share/tok.abc")).toBe(true);
    expect(isPublicRoute("GET", "/api/preview/share/tok.abc/status")).toBe(true);
    expect(isPublicRoute("POST", "/api/preview/share/tok.abc/approval")).toBe(true);
    expect(isPublicRoute("GET", "/api/preview/session")).toBe(true);
  });

  it("still requires JWT to mint a preview session, create a share or revoke one", () => {
    expect(isPublicRoute("POST", "/api/preview/sessions")).toBe(false);
    expect(isPublicRoute("POST", "/api/preview/shares")).toBe(false);
    expect(isPublicRoute("POST", "/api/preview/share/tok.abc/revoke")).toBe(false);
  });

  /**
   * G3: the whole signup surface is anonymous. It was shipped without these entries and every "Create my site"
   * click answered **401 at the edge** — the client posts to a relative `/api` path, so the edge is in front of it,
   * while the lane's ledger `curl :3100` checks bypassed the edge and passed. This test is the one that would have
   * caught it.
   */
  it("allows the whole signup surface without JWT", () => {
    for (const [method, pathname] of [
      ["POST", "/api/signup"],
      ["POST", "/api/signup/"],
      ["POST", "/api/signup/verify"],
      ["GET", "/api/signup/status"],
      ["POST", "/api/signup/retry"],
      ["GET", "/api/signup/slug"],
    ] as const) {
      expect(isPublicRoute(method, pathname), `${method} ${pathname}`).toBe(true);
    }
  });

  it("keeps signup paths that are not part of the surface authenticated", () => {
    // The declaration is per-operation, not a prefix: a future `/api/signup/admin` must not inherit anonymity.
    expect(isPublicRoute("DELETE", "/api/signup")).toBe(false);
    expect(isPublicRoute("GET", "/api/signup")).toBe(false);
    expect(isPublicRoute("POST", "/api/signup/status")).toBe(false);
    expect(isPublicRoute("POST", "/api/signup/admin")).toBe(false);
  });
});
