import { formRetentionLabels } from "@noname/layout-defaults";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  daysUntil,
  FormRetentionPanel,
  formatBytes,
  purgeCountdownParts,
  retentionDraft,
  retentionInput,
  retentionText,
} from "./FormRetentionPanel";

/**
 * The retention + quota panel (RFC-FORM-003 §6), rendered to static markup.
 *
 * What it pins: the storage figure is the capability's (`forms.upload.usage`) and shows the cap and the percentage,
 * the retention summary is the page's (rows, oldest, next purge), the declared window is editable and says it applies
 * at the next publish, and an unavailable usage read is **stated** rather than rendered as zero bytes.
 */

const retention = {
  rows: 12,
  archived: 2,
  oldestAt: "2026-01-15T10:00:00.000Z",
  nextPurgeAt: "2026-12-20T00:00:00.000Z",
  retentionDays: 90,
};

describe("formatBytes", () => {
  it("uses binary units with one decimal below 100, so 1.4 GB does not read as 1 GB", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(1.5 * 1024 * 1024 * 1024)).toBe("1.5 GB");
    expect(formatBytes(120 * 1024 * 1024 * 1024)).toBe("120 GB");
  });

  it("does not invent a figure for a broken value", () => {
    expect(formatBytes(-1)).toBe("—");
    expect(formatBytes(Number.NaN)).toBe("—");
  });
});

describe("purgeCountdown", () => {
  const now = new Date("2026-12-01T12:00:00.000Z");

  it("says when the sweep comes, in days", () => {
    expect(daysUntil("2026-12-11T12:00:00.000Z", now)).toBe(10);
    expect(purgeCountdownParts("2026-12-11T12:00:00.000Z", now)).toEqual({
      kind: "inDays",
      days: 10,
    });
    expect(purgeCountdownParts("2026-12-02T12:00:00.000Z", now)).toEqual({ kind: "tomorrow" });
    expect(purgeCountdownParts("2026-12-01T12:00:00.000Z", now)).toEqual({ kind: "today" });
  });

  it("reports an overdue purge rather than a negative day count", () => {
    expect(purgeCountdownParts("2026-11-21T12:00:00.000Z", now)).toEqual({
      kind: "overdue",
      days: 10,
    });
  });

  it("says nothing when nothing is scheduled", () => {
    expect(purgeCountdownParts(null)).toBeNull();
    expect(purgeCountdownParts("not-a-date")).toBeNull();
  });
});

describe("the retention input is seeded from the saved setting (DEF-WB-1)", () => {
  it("shows the window that arrives after the panel has already mounted", () => {
    // Mount: the submissions page is still in flight, so the panel gets no window. A `useState` initializer ran once
    // here and the 120 days that arrived a moment later never reached the input.
    expect(retentionDraft(null, null)).toBe("");
    // The page arrives: the box is the saved value now, and the button compares against that same number.
    expect(retentionDraft(120, null)).toBe("120");
    expect(retentionInput(120, retentionDraft(120, null))).toMatchObject({
      text: "120",
      value: 120,
      valid: true,
      changed: false,
    });
  });

  it("submits nothing for an untouched Save", () => {
    expect(retentionInput(120, "120").changed).toBe(false);
    // "Empty" against an inherited window is also nothing to change — not an empty patch.
    expect(retentionInput(null, "").changed).toBe(false);
    // Leading zeros are the same number, not an edit.
    expect(retentionInput(90, "090").changed).toBe(false);
  });

  it("submits a changed window, and treats an explicit clear as a change", () => {
    expect(retentionInput(120, "90")).toMatchObject({ value: 90, valid: true, changed: true });
    expect(retentionInput(120, "")).toMatchObject({ value: null, valid: true, changed: true });
  });

  it("never submits an invalid entry, and never calls it a change", () => {
    expect(retentionInput(120, "0")).toMatchObject({ value: null, valid: false, changed: false });
    expect(retentionInput(120, "999999").valid).toBe(false);
  });

  it("re-seeds when the saved value moves under an edit, so the box and the button agree", () => {
    // Typed while the panel still said "inherit"; then the page's 120 arrives. Keeping the edit would leave the
    // button about one number and the box showing another.
    expect(retentionDraft(120, { seeded: "", text: "200" })).toBe("120");
    expect(retentionText(120)).toBe("120");
    expect(retentionText(null)).toBe("");
  });

  it("renders the saved window in the box (the panel the operator sees is seeded)", () => {
    const html = renderToStaticMarkup(
      <FormRetentionPanel
        labels={formRetentionLabels}
        retention={retention}
        usage={null}
        retentionDays={120}
      />,
    );
    expect(html).toContain('value="120"');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Save retention<\/button>/);
  });
});

describe("FormRetentionPanel", () => {
  it("shows stored bytes against the cap, the file count and the percentage", () => {
    const html = renderToStaticMarkup(
      <FormRetentionPanel
        labels={formRetentionLabels}
        retention={retention}
        usage={{ usedBytes: 512 * 1024 * 1024, capBytes: 2 * 1024 * 1024 * 1024, files: 34 }}
        usageError={null}
        retentionDays={90}
        partialRetentionDays={30}
      />,
    );
    expect(html).toContain("512 MB");
    expect(html).toContain("2.0 GB");
    expect(html).toContain("25.0");
    expect(html).toContain("34");
    // The page's retention summary, next to it: rows and archived tombstones are different facts.
    expect(html).toContain("12");
    expect(html).toContain("+2 archived");
    expect(html).toContain("90 days");
    expect(html).toContain("30 days");
  });

  it("says the window applies at the next publish (it is frozen with the revision)", () => {
    const html = renderToStaticMarkup(
      <FormRetentionPanel
        labels={formRetentionLabels}
        retention={retention}
        usage={null}
        usageError={null}
        retentionDays={null}
      />,
    );
    expect(html).toContain("deployment default");
    expect(html).toContain("publish");
    expect(html).toContain("not capturing partials");
  });

  it("states an unavailable storage read instead of rendering zero bytes", () => {
    const html = renderToStaticMarkup(
      <FormRetentionPanel
        labels={formRetentionLabels}
        retention={null}
        usage={null}
        usageError="this deployment has no upload storage to meter"
        retentionDays={null}
      />,
    );
    expect(html).toContain("Storage usage is unavailable");
    expect(html).toContain("no upload storage");
    // The storage figures are dashed, never a fabricated 0 B.
    expect(html).not.toContain("0 B");
  });

  it("offers the save action only where the settings allow it, and reports the saved state", () => {
    const onSave = vi.fn();
    const html = renderToStaticMarkup(
      <FormRetentionPanel
        labels={formRetentionLabels}
        retention={retention}
        usage={{ usedBytes: 0, capBytes: 100, files: 0 }}
        usageError={null}
        retentionDays={90}
        onSave={onSave}
        saved
      />,
    );
    // The control exists, is disabled while the value is unchanged, and the copy says what a save means.
    expect(html).toContain("Save retention");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Save retention<\/button>/);
    expect(html).toContain("Retention saved");
  });
});
