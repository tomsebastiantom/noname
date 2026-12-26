import { describe, expect, it, vi } from "vitest";
import type { NotificationsStorage } from "./adapters/postgres";
import { createNotificationsService } from "./service";

const ORG = "org-1";

function buildService(options: { contacts?: boolean } = {}) {
  const upsertContact = vi.fn(async (input: Record<string, string>) => ({
    id: "contact-1",
    ...input,
  }));

  const service = createNotificationsService({
    secrets: { resolveCommsCredentials: vi.fn() },
    storage: {} as unknown as NotificationsStorage,
    queue: (() => ({ add: vi.fn() })) as never,
    content: { findById: vi.fn(), listEntriesPage: vi.fn(), resolve: vi.fn() },
    ...(options.contacts === false ? {} : { contacts: { upsertContact } as never }),
  });

  return { service, upsertContact };
}

describe("guest timezone capture", () => {
  it("stores a valid zone against the email, normalised", async () => {
    const { service, upsertContact } = buildService();

    await expect(
      service.rememberContactTimeZone(ORG, {
        email: "  Guest@Example.COM ",
        timezone: "Europe/Berlin",
      }),
    ).resolves.toEqual({ ok: true });

    expect(upsertContact).toHaveBeenCalledWith({
      orgId: ORG,
      email: "guest@example.com",
      timezone: "Europe/Berlin",
      source: "storefront",
    });
  });

  it("rejects a zone the runtime does not recognise", async () => {
    const { service, upsertContact } = buildService();
    const err = await service
      .rememberContactTimeZone(ORG, { email: "guest@example.com", timezone: "Mars/Olympus" })
      .catch((error: unknown) => error);

    expect((err as Error)?.constructor?.name).toBe("ValidationError");
    expect(upsertContact).not.toHaveBeenCalled();
  });

  it("rejects an address that is not an address", async () => {
    const { service, upsertContact } = buildService();
    const err = await service
      .rememberContactTimeZone(ORG, { email: "not-an-email", timezone: "UTC" })
      .catch((error: unknown) => error);

    expect((err as Error)?.constructor?.name).toBe("ValidationError");
    expect(upsertContact).not.toHaveBeenCalled();
  });

  it("refuses when contacts are not wired rather than pretending", async () => {
    const { service } = buildService({ contacts: false });
    const err = await service
      .rememberContactTimeZone(ORG, { email: "guest@example.com", timezone: "UTC" })
      .catch((error: unknown) => error);

    expect((err as Error)?.constructor?.name).toBe("ServiceUnavailableError");
  });
});
