import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AuditStamp } from "./AuditStamp";

describe("AuditStamp", () => {
  it("uses the shared actor label with its neutral fallback and a local timestamp", () => {
    const html = renderToStaticMarkup(
      <AuditStamp
        actor={{ userId: "user-1", displayName: "Ada Admin", email: null }}
        at="2026-12-26T02:37:59.000Z"
        unknownUserLabel="Unknown user"
      />,
    );
    expect(html).toContain("Ada Admin");
    expect(html).toContain(new Date("2026-12-26T02:37:59.000Z").toLocaleString());
  });

  it("falls back to the neutral label for an unresolved actor, never the raw id", () => {
    const html = renderToStaticMarkup(
      <AuditStamp
        actor={{ userId: "user-1", displayName: null, email: null }}
        at="2026-12-26T02:37:59.000Z"
        unknownUserLabel="Unknown user"
      />,
    );
    expect(html).toContain("Unknown user");
    expect(html).not.toContain("user-1");
  });

  it("omits a missing actor or timestamp and keeps an unreadable timestamp as stored", () => {
    expect(
      renderToStaticMarkup(
        <AuditStamp
          actor={{ userId: "user-1", displayName: "Ada Admin", email: null }}
          at={null}
          unknownUserLabel="Unknown user"
        />,
      ),
    ).toBe("Ada Admin");
    expect(
      renderToStaticMarkup(
        <AuditStamp actor={null} at="not-a-date" unknownUserLabel="Unknown user" />,
      ),
    ).toBe("not-a-date");
  });
});
