import { describe, expect, it } from "vitest";
import { bulkOutcomeLabel, parseTagInput } from "./bulk-tags-model";

/**
 * The bulk bar's label input (RFC-FORM-003 §6 "add tag").
 *
 * The parse is the client half of one rule the server also runs (`normalizeSubmissionTag` from the contract), and it
 * exists so the operator sees the label that will be stored **before** the request: a tag the server would refuse must
 * not 400 a whole batch of twenty rows with no clue which one was wrong.
 */
describe("parseTagInput", () => {
  it("splits on commas and whitespace, so the two things an operator types both become labels", () => {
    expect(parseTagInput("vip, follow-up").tags).toEqual(["vip", "follow-up"]);
    expect(parseTagInput("vip follow-up").tags).toEqual(["vip", "follow-up"]);
    expect(parseTagInput("  vip ,,  follow-up , ").tags).toEqual(["vip", "follow-up"]);
  });

  it("canonicalises the way the server does: lowercase, a leading # dropped, whitespace as a separator", () => {
    expect(parseTagInput("VIP").tags).toEqual(["vip"]);
    expect(parseTagInput("#follow-up").tags).toEqual(["follow-up"]);
    expect(parseTagInput("#follow up").tags).toEqual(["follow", "up"]);
    // A label with a space is typed with a dash — the panel's placeholder teaches it, and the preview shows the
    // labels that would be applied before the request is sent.
    expect(parseTagInput("follow-up").tags).toEqual(["follow-up"]);
  });

  it("deduplicates, so tagging 'vip, VIP' is one label and not two", () => {
    expect(parseTagInput("vip, VIP, vip").tags).toEqual(["vip"]);
  });

  it("reports what cannot be a tag instead of dropping it", () => {
    const parsed = parseTagInput("vip, q4/2026");
    expect(parsed.tags).toEqual(["vip"]);
    expect(parsed.invalid).toEqual(["q4/2026"]);
  });

  it("refuses a list longer than one call may apply", () => {
    const many = Array.from({ length: 11 }, (_, index) => `t${index}`).join(" ");
    expect(parseTagInput(many).tooMany).toBe(true);
    expect(parseTagInput("a b c").tooMany).toBe(false);
  });

  it("treats an empty or blank input as no tags at all", () => {
    expect(parseTagInput("").tags).toEqual([]);
    expect(parseTagInput("   ").tags).toEqual([]);
    expect(parseTagInput("").invalid).toEqual([]);
    expect(parseTagInput("").tooMany).toBe(false);
  });
});

describe("bulkOutcomeLabel", () => {
  it("names each action in the operator's words, so a tag is never reported as a deletion", () => {
    expect(bulkOutcomeLabel("tag", 2)).toBe("2 tagged");
    expect(bulkOutcomeLabel("untag", 2)).toBe("2 untagged");
    expect(bulkOutcomeLabel("delete", 2)).toBe("2 deleted");
    expect(bulkOutcomeLabel("archive", 2)).toBe("2 archived");
    expect(bulkOutcomeLabel("spam", 2)).toBe("2 marked spam");
  });
});
