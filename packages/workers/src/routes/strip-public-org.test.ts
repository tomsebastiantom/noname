import { describe, expect, it } from "vitest";
import {
  shouldStripBodyOrg,
  stripOrgFromPublicJsonBody,
  stripOrgFromSearch,
} from "./strip-public-org";

describe("strip-public-org", () => {
  it("strips orgId from analytics ingest bodies", () => {
    expect(shouldStripBodyOrg("/api/analytics/track", "POST")).toBe(true);
    expect(shouldStripBodyOrg("/api/analytics/spans", "POST")).toBe(true);
    const out = stripOrgFromPublicJsonBody(
      "/api/analytics/spans",
      JSON.stringify({
        orgId: "spoof-org",
        userId: "spoof-user",
        spans: [{ traceId: "a".repeat(32) }],
      }),
    );
    expect(JSON.parse(out)).toEqual({ spans: [{ traceId: "a".repeat(32) }] });
  });

  it("leaves batch track arrays unchanged", () => {
    const body = JSON.stringify([{ eventType: "page_view", sessionId: "s1" }]);
    expect(stripOrgFromPublicJsonBody("/api/analytics/track", body)).toBe(body);
  });

  it("strips context.orgId from flags evaluate", () => {
    const out = stripOrgFromPublicJsonBody(
      "/api/flags/evaluate",
      JSON.stringify({
        context: {
          orgId: "spoof",
          userId: "spoof-user",
          subject: { kind: "session", key: "00000000-0000-4000-8000-000000000001" },
          contextProperties: {},
        },
      }),
    );
    expect(JSON.parse(out)).toEqual({
      context: {
        subject: { kind: "session", key: "00000000-0000-4000-8000-000000000001" },
        contextProperties: {},
      },
    });
  });

  it("strips orgId from flags stream query", () => {
    expect(stripOrgFromSearch("/api/flags/stream", "?orgId=spoof&foo=1")).toBe("?foo=1");
  });
});
