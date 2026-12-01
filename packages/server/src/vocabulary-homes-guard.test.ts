import { describe, expect, it } from "vitest";
import {
  exportedNames,
  kernelStillCarriesVocabulary,
  vocabularyHomeViolations,
} from "../tools/vocabulary-homes";

/**
 * SHD-01 guard: the comms-provider vocabulary has one home.
 *
 * Logic lives in `server/tools/vocabulary-homes.ts` (the same split as `contract-type-homes`) because the invariant is repo-wide;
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
  });

  it("leaves the kernel package free of the vocabulary", () => {
    expect(kernelStillCarriesVocabulary()).toBe(false);
  });
});
