import { describe, expect, it } from "vitest";
import { ConflictError, ValidationError } from "../../kernel/errors/domain-error";
import { createInMemoryFlagStorage } from "./adapters/mock";
import { createFlagService } from "./service";

const ALICE = { type: "human" as const, id: "alice" };

async function createActiveFlag() {
  const storage = createInMemoryFlagStorage();
  const service = createFlagService(storage);
  const created = await service.create(
    "org-1",
    { key: "checkout", type: "boolean", defaultValue: true },
    ALICE,
  );
  return { storage, service, created };
}

describe("flag archive requires the flag to be off first", () => {
  it("refuses to archive an active flag at the service and storage boundaries", async () => {
    const { storage, service, created } = await createActiveFlag();

    await expect(service.archive("org-1", created.id, ALICE)).rejects.toBeInstanceOf(ConflictError);
    expect((await service.get("org-1", created.id))?.status).toBe("active");
    await expect(storage.archive("org-1", created.id, ALICE)).rejects.toBeInstanceOf(ConflictError);
    const history = await service.listRevisionsPage(
      "org-1",
      created.id,
      {},
      { limit: 50, position: null },
    );
    expect(history.items.map((row) => row.action)).toEqual(["created"]);
  });

  it("archives after deactivation and treats an already archived flag as a no-op", async () => {
    const { service, created } = await createActiveFlag();

    await service.update("org-1", created.id, { status: "inactive" }, ALICE);
    const archived = await service.archive("org-1", created.id, ALICE);
    expect(archived.status).toBe("archived");
    const again = await service.archive("org-1", created.id, ALICE);
    expect(again.status).toBe("archived");

    const history = await service.listRevisionsPage(
      "org-1",
      created.id,
      {},
      { limit: 50, position: null },
    );
    expect(history.items.map((row) => row.action)).toEqual(["archived", "updated", "created"]);
  });

  it("refuses to set archived through the ordinary update action", async () => {
    const { service, created } = await createActiveFlag();

    await expect(
      service.update("org-1", created.id, { status: "archived" } as never, ALICE),
    ).rejects.toBeInstanceOf(ValidationError);
    expect((await service.get("org-1", created.id))?.status).toBe("active");
  });
});
