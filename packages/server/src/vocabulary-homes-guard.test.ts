import { describe, expect, it } from "vitest";
import {
  declaresNameForTest,
  exportedNames,
  kernelStillCarriesVocabulary,
  reExportsVocabularyForTest,
  vocabularyHomeViolations,
} from "./vocabulary-homes.test-helper";

/**
 * SHD-01 guard: the comms-provider vocabulary has one home.
 *
 * Logic lives in `server/src/vocabulary-homes.test-helper.ts` (the same split as `contract-type-homes`) because the invariant is repo-wide;
 * names are derived from the owner module, so this test does not have to be edited when the vocabulary changes shape.
 */
describe("vocabulary homes", () => {
  it("derives the names it protects from the owner module", () => {
    const names = exportedNames();
    expect(names).toEqual(
      expect.arrayContaining([
        "COMMS_PROVIDERS",
        "COMMS_EMAIL_PROVIDERS",
        "COMMS_SMS_PROVIDERS",
        "commsProviderSchema",
        "isCommsProviderName",
      ]),
    );
  });

  it("finds no other declaration or re-export of those names", () => {
    expect(vocabularyHomeViolations()).toEqual([]);
  }, 60_000);

  it("does not read an inline type import as a declaration", () => {
    // The guard once flagged `type CommsProviderName,` inside a multi-line import; imports are references, not declarations.
    const source = [
      "import {",
      "  type CommsProviderName,",
      "  commsProviderSchema,",
      '} from "@noname/contracts";',
      "export const providers: CommsProviderName[] = [];",
    ].join("\n");

    expect(declaresNameForTest(source, "CommsProviderName")).toBe(false);
  });

  it("still catches a real re-declaration", () => {
    expect(
      declaresNameForTest("export type CommsProviderName = string;", "CommsProviderName"),
    ).toBe(true);
  });

  it("still catches a real forwarding re-export", () => {
    expect(
      reExportsVocabularyForTest('export { commsProviderSchema } from "@noname/contracts";'),
    ).toContain("commsProviderSchema");
    expect(
      reExportsVocabularyForTest('export type { CommsProviderName } from "@noname/contracts";'),
    ).toContain("CommsProviderName");
    expect(reExportsVocabularyForTest("export type CommsProviderName = string;")).toEqual([]);
  });

  it("leaves the kernel package free of the vocabulary", () => {
    expect(kernelStillCarriesVocabulary()).toBe(false);
  });
});
