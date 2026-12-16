import { describe, expect, it } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import { formDefinitionDigest } from "../../kernel/forms-digest";
import { createFormsService } from "./service";
import { memoryStorage } from "./test-storage";

/**
 * The settings merge (RFC-FORM-003 §5.3, §6) — `PATCH /api/forms/:id/settings`.
 *
 * The residual this closes (L17 D13): the only way to save one setting was to send the whole map back, so a panel
 * holding a copy from a minute ago could revert a setting another tab saved. Two rules make that impossible now:
 *
 * 1. **Merge, not replace.** Only the supplied keys are written; an absent key is untouched. RFC 7396's JSON Merge
 *    Patch is the precedent, including its one convention used here: an explicit `null` removes a key.
 * 2. **`baseHash` when the client holds one.** The digest is compared at write time, exactly like the definition
 *    `PUT`, so a concurrent change is refused (409) instead of reverted.
 *
 * The password gate is the exception that proves both: it is write-only, stored hashed, and the read projection
 * (`passwordProtected`) never round-trips back into storage.
 */

const ORG = "org-1";

const fields = [{ key: "email", type: "email" as const, label: "Email", required: true }];

async function setup() {
  const storage = memoryStorage();
  const forms = createFormsService({ storage });
  const created = await forms.create(ORG, {
    title: "Intake",
    fields,
    settings: { closedMessage: "The workshop is full.", retentionDays: 90 },
  });
  return { forms, storage, formId: created.id };
}

describe("merging a settings patch", () => {
  it("writes only the supplied key and leaves the rest alone", async () => {
    const harness = await setup();
    const patched = await harness.forms.patchSettings(ORG, harness.formId, { retentionDays: 30 });
    expect(patched.definition.settings?.retentionDays).toBe(30);
    // The setting the patch did not name is still there: this is the whole point — a one-key save cannot revert it.
    expect(patched.definition.settings?.closedMessage).toBe("The workshop is full.");
  });

  it("removes a key on an explicit null (RFC 7396) — 'inherit the default', not 'empty string'", async () => {
    const harness = await setup();
    const patched = await harness.forms.patchSettings(ORG, harness.formId, { closedMessage: null });
    expect(patched.definition.settings).not.toHaveProperty("closedMessage");
    expect(patched.definition.settings?.retentionDays).toBe(90);
  });

  it("refuses a value the authoring gate would refuse, naming the key", async () => {
    const harness = await setup();
    await expect(
      harness.forms.patchSettings(ORG, harness.formId, { closeAt: "next tuesday" }),
    ).rejects.toBeInstanceOf(ValidationError);
    // Nothing was written: a refused patch is not a half-applied one.
    expect(
      (await harness.forms.get(ORG, harness.formId))?.definition.settings?.closeAt,
    ).toBeUndefined();
  });

  it("refuses a patch derived from a stale read, instead of reverting the concurrent save", async () => {
    const harness = await setup();
    const read = await harness.forms.get(ORG, harness.formId);
    if (!read) throw new Error("form missing");
    // The client's digest of what it read. It must be accepted — the definition it saw is the one the server hashes
    // (the read projection, not the raw row), or every save of a protected form would report "stale".
    const baseHash = formDefinitionDigest(read.definition);
    await harness.forms.patchSettings(ORG, harness.formId, { retentionDays: 30 }, baseHash);

    // Another writer saves between this client's read and its write.
    await harness.forms.patchSettings(ORG, harness.formId, { closedMessage: "Closed." });
    await expect(
      harness.forms.patchSettings(ORG, harness.formId, { retentionDays: 60 }, baseHash),
    ).rejects.toMatchObject({ code: "FORM_PATCH_STALE", httpStatus: 409 });
    // Their value survived; ours did not overwrite it.
    const after = await harness.forms.get(ORG, harness.formId);
    expect(after?.definition.settings?.closedMessage).toBe("Closed.");
    expect(after?.definition.settings?.retentionDays).toBe(30);
  });
});

describe("the password gate on the settings route", () => {
  it("stores a hash, exposes only the projection, and never the hash", async () => {
    const harness = await setup();
    const patched = await harness.forms.patchSettings(ORG, harness.formId, {
      password: "open sesame",
    });
    expect(patched.definition.settings?.passwordProtected).toBe(true);
    // The DTO the admin reads carries no credential: a hash in a payload is a hash an attacker can grind offline.
    const serialized = JSON.stringify(patched);
    expect(serialized).not.toContain("open sesame");
    expect(serialized).not.toContain('"salt"');
    expect(serialized).not.toContain('"hash"');
    // …and the same is true of the list, which every operator screen renders.
    expect(
      JSON.stringify(await harness.forms.list(ORG, { limit: 50, position: null })),
    ).not.toContain('"salt"');
  });

  it("removes the gate on a null password", async () => {
    const harness = await setup();
    await harness.forms.patchSettings(ORG, harness.formId, { password: "open sesame" });
    const cleared = await harness.forms.patchSettings(ORG, harness.formId, { password: null });
    expect(cleared.definition.settings?.passwordProtected).toBeUndefined();
    // A publish of the cleared draft serves the form with no gate — the visitor is never asked for the old one.
    await harness.forms.publish(ORG, harness.formId);
    expect(
      (await harness.forms.get(ORG, harness.formId))?.definition.settings?.password,
    ).toBeUndefined();
  });

  it("a whole-definition save cannot drop the gate or replace it with the read projection", async () => {
    const harness = await setup();
    await harness.forms.patchSettings(ORG, harness.formId, { password: "open sesame" });
    const read = await harness.forms.get(ORG, harness.formId);
    if (!read) throw new Error("form missing");

    // The editor posts the definition it holds — projection and all, which is exactly what a naive save would store.
    await harness.forms.update(ORG, harness.formId, {
      settings: { ...(read.definition.settings ?? {}), closedMessage: "Edited." },
    });

    const after = await harness.forms.get(ORG, harness.formId);
    expect(after?.definition.settings?.passwordProtected).toBe(true);
    expect(after?.definition.settings?.closedMessage).toBe("Edited.");
    // The stored row still holds the secret: it is a write-only value, and a definition save is not its writer.
    const row = harness.storage.rows.find((entry) => entry.id === harness.formId);
    const stored = (row?.data.settings ?? {}) as Record<string, unknown>;
    expect(stored.password).toMatchObject({ algorithm: "scrypt" });
    expect(stored.passwordProtected).toBeUndefined();
  });

  it("drops a plaintext password sent to the definition save, so it can never reach storage", async () => {
    const harness = await setup();
    // The editor's save is not the password's writer. A caller that puts a plaintext in the settings gets it **dropped**
    // (the stored secret wins), because the alternative — storing it — is the defect the hash exists to prevent. The
    // storage gate refuses a plaintext too (`validateFormDefinition`), which is what covers every other write path.
    await harness.forms.update(ORG, harness.formId, {
      settings: { password: "hunter2" } as never,
    });
    const row = harness.storage.rows.find((entry) => entry.id === harness.formId);
    expect(JSON.stringify(row?.data.settings)).not.toContain("hunter2");
    expect((row?.data.settings as Record<string, unknown> | undefined)?.password).toBeUndefined();
  });

  it("ignores the read projection as a setting", async () => {
    const harness = await setup();
    const patched = await harness.forms.patchSettings(ORG, harness.formId, {
      passwordProtected: true,
    });
    // A client cannot assert that a gate exists: the flag is derived from the stored secret, which is still absent.
    expect(patched.definition.settings?.passwordProtected).toBeUndefined();
  });
});
