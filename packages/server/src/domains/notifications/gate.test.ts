import { describe, expect, it } from "vitest";
import type {
  AddSuppressionInput,
  CommsChannel,
  CommsContact,
  CommsContactStorage,
  ConsentPurpose,
  ConsentState,
} from "./contacts";
import { createCommsGate } from "./gate";

const ORG = "org-1";

function contact(overrides: Partial<CommsContact> = {}): CommsContact {
  return {
    id: "contact-1",
    orgId: ORG,
    userId: "user-1",
    email: "jane@example.com",
    phone: "+14165550123",
    displayName: null,
    locale: "en-US",
    timezone: null,
    source: "test",
    externalRef: null,
    verifiedAt: null,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function memoryStorage(
  seed: {
    contacts?: CommsContact[];
    consents?: Array<[ConsentPurpose, ConsentState]>;
    suppressed?: Array<[CommsChannel, string]>;
    allowlist?: Array<[CommsChannel, string]>;
  } = {},
) {
  const contacts = seed.contacts ?? [];
  const consents = new Map(seed.consents ?? []);
  const suppressed = new Set((seed.suppressed ?? []).map(([c, a]) => `${c}:${a}`));
  const allowlist = seed.allowlist ?? [];

  const storage: CommsContactStorage = {
    async findContactById(_orgId, id) {
      return contacts.find((c) => c.id === id) ?? null;
    },
    async findContactByUserId(_orgId, userId) {
      return contacts.find((c) => c.userId === userId) ?? null;
    },
    async findContactByAddress(_orgId, channel, address) {
      return (
        contacts.find((c) => (channel === "sms" ? c.phone === address : c.email === address)) ??
        null
      );
    },
    async upsertContact(input) {
      const existing = contacts.find(
        (c) =>
          (input.userId && c.userId === input.userId) || (input.email && c.email === input.email),
      );
      if (existing) return existing;
      const created = contact({
        id: `contact-${contacts.length + 1}`,
        userId: input.userId ?? null,
        email: input.email ?? null,
        phone: input.phone ?? null,
        source: input.source,
      });
      contacts.push(created);
      return created;
    },
    async softDeleteContact() {},
    async appendConsent() {},
    async getConsentState(_orgId, _contactId, purpose) {
      return consents.get(purpose) ?? "unknown";
    },
    async addSuppression(input: AddSuppressionInput) {
      suppressed.add(`${input.channel}:${input.address}`);
      return true;
    },
    async isSuppressed(_orgId, channel, address) {
      return suppressed.has(`${channel}:${address}`);
    },
    async recordContactEvent() {},
    async listTestAllowlist(_orgId, channel) {
      return allowlist
        .filter(([c]) => c === channel)
        .map(([c, a]) => ({ orgId: ORG, channel: c, address: a }));
    },
    async listContacts() {
      return contacts.map((entry) => ({
        ...entry,
        cursorCreatedAt: `${entry.createdAt.toISOString().slice(0, -1)}000`,
      }));
    },
  };

  return storage;
}

describe("comms gate", () => {
  it("resolves the contact's email when no address is passed", async () => {
    const gate = createCommsGate({
      storage: memoryStorage({ contacts: [contact()], consents: [["transactional", "unknown"]] }),
    });
    const decision = await gate(ORG, {
      channel: "email",
      purpose: "transactional",
      userId: "user-1",
    });
    expect(decision).toMatchObject({ ok: true, to: "jane@example.com", contactId: "contact-1" });
  });

  it("reports no_contact when there is no contact and no address", async () => {
    const gate = createCommsGate({ storage: memoryStorage() });
    const decision = await gate(ORG, {
      channel: "email",
      purpose: "transactional",
      userId: "missing",
    });
    expect(decision).toEqual({ ok: false, reason: "no_contact", contactId: null });
  });

  it("reports no_address for an explicit but invalid address", async () => {
    const gate = createCommsGate({ storage: memoryStorage({ contacts: [contact()] }) });
    const decision = await gate(ORG, {
      channel: "email",
      purpose: "transactional",
      contactId: "contact-1",
      address: "not-an-email",
    });
    expect(decision).toMatchObject({ ok: false, reason: "no_address" });
  });

  it("refuses a suppressed address before considering consent", async () => {
    const gate = createCommsGate({
      storage: memoryStorage({
        contacts: [contact()],
        consents: [["transactional", "granted"]],
        suppressed: [["email", "jane@example.com"]],
      }),
    });
    const decision = await gate(ORG, {
      channel: "email",
      purpose: "transactional",
      contactId: "contact-1",
    });
    expect(decision).toMatchObject({ ok: false, reason: "suppressed" });
  });

  it("blocks marketing when consent was never granted", async () => {
    const gate = createCommsGate({ storage: memoryStorage({ contacts: [contact()] }) });
    const decision = await gate(ORG, {
      channel: "email",
      purpose: "marketing",
      contactId: "contact-1",
    });
    expect(decision).toMatchObject({ ok: false, reason: "no_consent" });
  });

  it("allows marketing once granted, and blocks it again when withdrawn", async () => {
    const storage = memoryStorage({ contacts: [contact()], consents: [["marketing", "granted"]] });
    const gate = createCommsGate({ storage });
    await expect(
      gate(ORG, { channel: "email", purpose: "marketing", contactId: "contact-1" }),
    ).resolves.toMatchObject({ ok: true });

    const withdrawn = memoryStorage({
      contacts: [contact()],
      consents: [["marketing", "withdrawn"]],
    });
    await expect(
      createCommsGate({ storage: withdrawn })(ORG, {
        channel: "email",
        purpose: "marketing",
        contactId: "contact-1",
      }),
    ).resolves.toMatchObject({ ok: false, reason: "no_consent" });
  });

  it("never blocks transactional mail on consent", async () => {
    const gate = createCommsGate({
      storage: memoryStorage({ contacts: [contact()], consents: [["transactional", "withdrawn"]] }),
    });
    await expect(
      gate(ORG, { channel: "email", purpose: "transactional", contactId: "contact-1" }),
    ).resolves.toMatchObject({ ok: true });
  });

  it("allows service mail unless it was withdrawn", async () => {
    const unknown = memoryStorage({ contacts: [contact()] });
    await expect(
      createCommsGate({ storage: unknown })(ORG, {
        channel: "email",
        purpose: "service",
        contactId: "contact-1",
      }),
    ).resolves.toMatchObject({ ok: true });

    const withdrawn = memoryStorage({
      contacts: [contact()],
      consents: [["service", "withdrawn"]],
    });
    await expect(
      createCommsGate({ storage: withdrawn })(ORG, {
        channel: "email",
        purpose: "service",
        contactId: "contact-1",
      }),
    ).resolves.toMatchObject({ ok: false, reason: "no_consent" });
  });

  it("redirects to the allowlist in test mode and marks the send sandboxed", async () => {
    const gate = createCommsGate({
      storage: memoryStorage({
        contacts: [contact()],
        consents: [["transactional", "granted"]],
        allowlist: [["email", "sandbox@noname.test"]],
      }),
      testMode: () => true,
    });
    const decision = await gate(ORG, {
      channel: "email",
      purpose: "transactional",
      contactId: "contact-1",
    });
    expect(decision).toMatchObject({
      ok: true,
      to: "sandbox@noname.test",
      sandbox: true,
    });
  });

  it("refuses to send in test mode when the tenant has no allowlist", async () => {
    const gate = createCommsGate({
      storage: memoryStorage({ contacts: [contact(), contact({ id: "c2" })] }),
      testMode: () => true,
    });
    await expect(
      gate(ORG, { channel: "email", purpose: "transactional", contactId: "contact-1" }),
    ).resolves.toMatchObject({ ok: false, reason: "test_mode_blocked" });
  });
});
