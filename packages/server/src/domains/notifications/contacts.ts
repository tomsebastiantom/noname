/**
 * Contacts — the noun the communication layer was missing (RFC-COMMS-001 §4.1).
 *
 * One row per person per tenant. ZITADEL stays the identity source; this table is the delivery
 * projection, and it is the only place a message can get an address from.
 */

export type CommsChannel = "email" | "sms" | "push" | "in_app";

export type ConsentPurpose = "transactional" | "service" | "marketing";

export type ConsentState = "granted" | "withdrawn" | "unknown";

export type SuppressionReason = "hard_bounce" | "complaint" | "unsubscribe" | "manual" | "legal";

export interface CommsContact {
  id: string;
  orgId: string;
  userId: string | null;
  email: string | null;
  phone: string | null;
  displayName: string | null;
  locale: string;
  timezone: string | null;
  source: string;
  externalRef: string | null;
  verifiedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertContactInput {
  orgId: string;
  userId?: string | null;
  email?: string | null;
  phone?: string | null;
  displayName?: string | null;
  locale?: string | null;
  timezone?: string | null;
  source: string;
  externalRef?: string | null;
}

export interface AppendConsentInput {
  orgId: string;
  contactId: string;
  purpose: ConsentPurpose;
  state: ConsentState;
  textVersion: string;
  source: string;
  evidence?: Record<string, unknown>;
}

export interface AddSuppressionInput {
  orgId: string;
  channel: CommsChannel;
  address: string;
  reason: SuppressionReason;
  provider?: string | null;
  providerEventId?: string | null;
}

export interface TestAllowlistEntry {
  orgId: string;
  channel: CommsChannel;
  address: string;
}

export interface RecordContactEventInput {
  orgId: string;
  contactId: string;
  type:
    | "created"
    | "address_changed"
    | "consent_granted"
    | "consent_withdrawn"
    | "suppressed"
    | "suppression_removed"
    | "deleted"
    | "skipped"
    /** Observe mode: the gate would have skipped this, but the send continued. */
    | "would_skip";
  reason?: string | null;
  actorId?: string | null;
}

/**
 * Persistence port. Kept structural so the notifications domain does not depend on Drizzle and the
 * tests can use an in-memory store.
 */
export interface CommsContactStorage {
  findContactById(orgId: string, id: string): Promise<CommsContact | null>;
  findContactByUserId(orgId: string, userId: string): Promise<CommsContact | null>;
  findContactByAddress(
    orgId: string,
    channel: CommsChannel,
    address: string,
  ): Promise<CommsContact | null>;
  upsertContact(input: UpsertContactInput): Promise<CommsContact>;
  softDeleteContact(orgId: string, id: string): Promise<void>;
  appendConsent(input: AppendConsentInput): Promise<void>;
  getConsentState(orgId: string, contactId: string, purpose: ConsentPurpose): Promise<ConsentState>;
  addSuppression(input: AddSuppressionInput): Promise<boolean>;
  isSuppressed(orgId: string, channel: CommsChannel, address: string): Promise<boolean>;
  recordContactEvent(input: RecordContactEventInput): Promise<void>;
  /** Grouped by reason — the observe-mode report (RFC-COMMS-001 §6.5). */
  countContactEvents(
    orgId: string,
    type: string,
    since: Date,
  ): Promise<Array<{ reason: string; count: number }>>;
  listTestAllowlist(orgId: string, channel: CommsChannel): Promise<TestAllowlistEntry[]>;
  /** People admin page (RFC-COMMS-001 §4.6). */
  listContacts(orgId: string, limit?: number): Promise<CommsContact[]>;
}

/** Lowercase + trim. The stored address is the address we index and send to. */
export function normalizeEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length < 3 || trimmed.length > 320) return null;
  // One @, something either side, and a dot in the domain. Deliberately not RFC 5322: we are not
  // deciding whether the address is real, only whether it is a plausible address to try.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return null;
  return trimmed;
}

/** Digits with a leading +, 8–15 long. Strips spaces, dashes, dots and parentheses. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const digits = raw.replace(/[^\d]/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

export function normalizeAddress(
  channel: CommsChannel,
  raw: string | null | undefined,
): string | null {
  if (channel === "email") return normalizeEmail(raw);
  if (channel === "sms") return normalizePhone(raw);
  // push tokens and in-app identities are opaque; only trim.
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return trimmed.length > 0 ? trimmed : null;
}

/** The address this contact has for a channel, normalised, or null. */
export function contactAddress(contact: CommsContact, channel: CommsChannel): string | null {
  if (channel === "email") return contact.email;
  if (channel === "sms") return contact.phone;
  // push/in_app address by device token or user id, resolved elsewhere (RFC-002).
  return contact.userId;
}

export function addressFieldFor(channel: CommsChannel): "email" | "phone" {
  return channel === "sms" ? "phone" : "email";
}
