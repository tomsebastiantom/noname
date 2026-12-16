import { beforeAll, describe, expect, it } from "vitest";
import { createCursorCodec, InvalidCursorError } from "../../kernel/http/pagination";
import {
  createFormsService,
  FORM_LIST_CURSOR_KIND,
  formListFingerprint,
} from "./service";
import { memoryStorage } from "./test-storage";
import type { FormListCursorPosition } from "./ports";

const ORG = "org-list";
const cursorCodec = createCursorCodec({ keys: [{ version: "test", secret: "l".repeat(32) }] });

const validForm = {
  title: "Spring intake",
  fields: [{ key: "email", type: "email" as const, label: "Email" }],
};

describe("admin forms list cursor page", () => {
  let forms: ReturnType<typeof createFormsService>;
  const storage = memoryStorage();

  beforeAll(async () => {
    forms = createFormsService({ storage, cursorCodec });
    const created = [];
    for (let index = 0; index < 4; index += 1) {
      created.push(
        await forms.create(ORG, { ...validForm, title: `Form ${index}`, slug: `form-${index}` }),
      );
    }
    await forms.archive(ORG, created[1]!.id);
    for (const row of storage.rows) row.updatedAt = new Date("2026-12-01T10:00:00.000Z");
  });

  it("walks updatedAt DESC, id DESC by size 1 with equal timestamps, no duplicates or gaps", async () => {
    const seen: string[] = [];
    let position: FormListCursorPosition | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await forms.list(ORG, { limit: 1, position });
      expect(page.items.length).toBeLessThanOrEqual(1);
      seen.push(...page.items.map((row) => row.id));
      if (page.nextCursor === null) break;
      position = cursorCodec.decode<FormListCursorPosition>(page.nextCursor, {
        kind: FORM_LIST_CURSOR_KIND,
        fingerprint: formListFingerprint(),
      });
    }
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(3);
  });

  it("continues from the cursor after the boundary row is deleted", async () => {
    const first = await forms.list(ORG, { limit: 1, position: null });
    expect(first.nextCursor).toBeTruthy();
    // The store test double shares the rows; deleting the boundary row must not lose the self-contained position.
    const storage = memoryStorage();
    const service = createFormsService({ storage, cursorCodec });
    const a = await service.create(ORG, { ...validForm, title: "A", slug: "a" });
    const b = await service.create(ORG, { ...validForm, title: "B", slug: "b" });
    const page1 = await service.list(ORG, { limit: 1, position: null });
    const position = cursorCodec.decode<FormListCursorPosition>(page1.nextCursor!, {
      kind: FORM_LIST_CURSOR_KIND,
      fingerprint: formListFingerprint(),
    });
    storage.rows.splice(
      storage.rows.findIndex((row) => row.id === page1.items[0]!.id),
      1,
    );
    const page2 = await service.list(ORG, { limit: 1, position });
    expect(page2.items).toHaveLength(1);
    expect([a.id, b.id]).toContain(page2.items[0]!.id);
  });

  it("binds the cursor to the forms list query and rejects another query", async () => {
    const first = await forms.list(ORG, { limit: 1, position: null });
    const fingerprint = formListFingerprint();
    const other = `${fingerprint.slice(0, -1)}${fingerprint.endsWith("0") ? "1" : "0"}`;
    expect(() =>
      cursorCodec.decode(first.nextCursor!, {
        kind: FORM_LIST_CURSOR_KIND,
        fingerprint: other,
      }),
    ).toThrow(InvalidCursorError);
  });

  it("rejects a malformed position tuple", async () => {
    await expect(
      forms.list(ORG, { limit: 1, position: ["not-a-timestamp", "not-a-uuid"] as const }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });
});
