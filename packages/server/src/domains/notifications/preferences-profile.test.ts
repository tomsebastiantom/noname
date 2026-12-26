import { describe, expect, it, vi } from "vitest";
import type { NotificationsStorage } from "./adapters/postgres";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "./preferences";
import { createNotificationsService } from "./service";

const ORG = "org-1";
const USER = "user-1";

function buildService(options: { timezone?: string | null; contacts?: boolean } = {}) {
  const contact = {
    id: "contact-1",
    orgId: ORG,
    userId: USER,
    email: "jane@example.com",
    phone: null,
    locale: "en-US",
    timezone: options.timezone ?? null,
  };

  const updateContactTimeZone = vi.fn(async (_orgId: string, _id: string, tz: string | null) => {
    contact.timezone = tz;
  });
  const upsertContact = vi.fn(async () => contact);
  const findContactByUserId = vi.fn(async () => contact);

  const storage = {
    getPreferences: vi.fn(async () => ({
      orgId: ORG,
      userId: USER,
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
      updatedAt: new Date(),
    })),
    upsertPreferences: vi.fn(async (_orgId: string, _userId: string, patch: object) => ({
      orgId: ORG,
      userId: USER,
      preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, ...patch },
      updatedAt: new Date(),
    })),
  };

  const service = createNotificationsService({
    secrets: { resolveCommsCredentials: vi.fn() },
    storage: storage as unknown as NotificationsStorage,
    queue: (() => ({ add: vi.fn() })) as never,
    content: { findById: vi.fn(), listEntriesPage: vi.fn(), resolve: vi.fn() },
    ...(options.contacts === false
      ? {}
      : {
          contacts: {
            findContactByUserId,
            upsertContact,
            updateContactTimeZone,
          } as never,
        }),
  });

  return { service, updateContactTimeZone, storage };
}

describe("communication preferences and timezone", () => {
  it("returns the contact timezone with the preferences", async () => {
    const { service } = buildService({ timezone: "Europe/Berlin" });
    await expect(service.getPreferences(ORG, USER)).resolves.toMatchObject({
      timezone: "Europe/Berlin",
    });
  });

  it("writes a valid IANA zone to the contact", async () => {
    const { service, updateContactTimeZone } = buildService();
    const result = await service.updatePreferences(ORG, USER, { timezone: "America/Toronto" });

    expect(updateContactTimeZone).toHaveBeenCalledWith(ORG, "contact-1", "America/Toronto");
    expect(result).toMatchObject({ timezone: "America/Toronto" });
  });

  it("rejects a zone the runtime does not recognise", async () => {
    const { service, updateContactTimeZone } = buildService();
    const err = await service
      .updatePreferences(ORG, USER, { timezone: "Mars/Olympus" })
      .catch((error: unknown) => error);

    expect((err as Error)?.constructor?.name).toBe("ValidationError");
    expect(updateContactTimeZone).not.toHaveBeenCalled();
  });

  it("clears the zone with null", async () => {
    const { service, updateContactTimeZone } = buildService({ timezone: "Europe/Berlin" });
    await service.updatePreferences(ORG, USER, { timezone: null });
    expect(updateContactTimeZone).toHaveBeenCalledWith(ORG, "contact-1", null);
  });

  it("still saves channel prefs when contacts are not wired", async () => {
    const { service, storage } = buildService({ contacts: false });
    await expect(
      service.updatePreferences(ORG, USER, { channels: { email: false } as never }),
    ).resolves.toMatchObject({ timezone: null });
    expect(storage.upsertPreferences).toHaveBeenCalled();
  });
});
