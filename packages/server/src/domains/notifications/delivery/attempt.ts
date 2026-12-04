import type { CommsProviderName } from "@noname/contracts";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import type { CommsCredentials, SecretsService } from "../../secrets/ports";
import { getEmailSender } from "../adapters/email";
import type { CommsDeliveryRow, NotificationsStorage } from "../adapters/postgres";
import { getPushSender } from "../adapters/push";
import type { Breaker } from "../breaker";
import { isRetryableProviderError } from "./retry";

/**
 * Delivery attempts (SRV-CM-05 step 2): *which* transport carries the row, and what the caller has
 * to record afterwards.
 *
 * This is policy, not transport plumbing. Push does not use Vault comms credentials (the platform
 * picks the transport from the row's provider) and a dead device is terminal, so it retires the token
 * and suppresses the address; email and SMS walk the tenant's failover chain, moving to the next
 * provider only for a failure that would fail the same way everywhere.
 *
 * The two channels get their own entry point because their terminal states differ (`unregistered`
 * has no mail equivalent) and because the recording sites are pinned per path — see the note in
 * `worker.ts`.
 */
export type AttemptResult = { provider: string; messageId: string };

export type PushOutcome = ({ kind: "sent" } & AttemptResult) | { kind: "unregistered" };

export interface MailingAttemptDeps {
  secrets: Pick<SecretsService, "resolveCommsCredentials">;
  /** Primary → failover order for the tenant (RFC-COMMS-001 §5.4). Absent = single provider. */
  resolveChain?: (orgId: string) => Promise<CommsProviderName[]>;
  breaker?: Breaker;
  /** Which provider the attempt is about to use; the caller records it on its span. */
  onProvider?: (provider: string) => void;
}

export interface PushAttemptDeps {
  /** The two writes a dead device needs: retire the token, suppress the address. */
  storage: Pick<NotificationsStorage, "deleteDeviceTokenByToken" | "addSuppression">;
}

/** The push payload is JSON in `body_text` (RFC-COMMS-002 §6); a malformed row sends an empty body. */
function parsePushPayload(raw: string | null): {
  title?: string;
  body?: string;
  deepLink?: string;
} {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as { title?: unknown; body?: unknown; deepLink?: unknown };
    return {
      ...(typeof parsed.title === "string" ? { title: parsed.title } : {}),
      ...(typeof parsed.body === "string" ? { body: parsed.body } : {}),
      ...(typeof parsed.deepLink === "string" ? { deepLink: parsed.deepLink } : {}),
    };
  } catch (cause) {
    noteSwallowed("notifications.worker-payload", cause);
    return {};
  }
}

/**
 * One attempt with one provider. Kept separate from the failover loop so the loop reads as policy
 * rather than as a nest of ifs: SMS has a single adapter, email picks by provider.
 */
async function sendOnce(
  credentials: CommsCredentials,
  row: CommsDeliveryRow,
): Promise<AttemptResult> {
  if (row.channel === "sms") {
    if (credentials.provider !== "twilio") {
      throw new ServiceUnavailableError("SMS delivery requires Twilio credentials");
    }
    const { getSmsSender } = await import("../adapters/sms");
    return getSmsSender("twilio").send(credentials, {
      to: row.toAddress,
      body: row.bodyText ?? "",
    });
  }

  return getEmailSender(credentials.provider).send(credentials, {
    to: row.toAddress,
    subject: row.subject ?? "",
    html: row.bodyHtml ?? "",
    text: row.bodyText ?? undefined,
    headers: row.headers ?? undefined,
  });
}

/** Push (RFC-COMMS-002 §7): transport by platform, configured from the environment. Throws when it could not send. */
export async function deliverPushAttempt(
  deps: PushAttemptDeps,
  orgId: string,
  row: CommsDeliveryRow,
): Promise<PushOutcome> {
  const payload = parsePushPayload(row.bodyText);
  const result = await getPushSender(row.provider).send({
    token: row.toAddress,
    title: payload.title ?? row.subject ?? "",
    body: payload.body ?? "",
    deepLink: payload.deepLink,
  });

  if (result.unregistered) {
    await deps.storage.deleteDeviceTokenByToken(orgId, row.toAddress);
    await deps.storage.addSuppression({
      orgId,
      channel: "push",
      address: row.toAddress,
      reason: "unregistered",
    });
    return { kind: "unregistered" };
  }

  return { kind: "sent", provider: result.provider, messageId: result.messageId };
}

/** Email and SMS (RFC-COMMS-001 §5.4): primary first, then the configured failover. Throws when no provider delivered. */
export async function deliverMailingAttempt(
  deps: MailingAttemptDeps,
  orgId: string,
  row: CommsDeliveryRow,
): Promise<AttemptResult> {
  const chain = (await deps.resolveChain?.(orgId)) ?? [];
  const candidates: Array<CommsProviderName | undefined> = chain.length > 0 ? chain : [undefined];

  let lastError: unknown = null;

  for (const provider of candidates) {
    if (provider && (await deps.breaker?.isOpen(orgId, provider))) {
      // The breaker is open: this provider failed recently, go straight to the fallback.
      continue;
    }

    const credentials = await deps.secrets.resolveCommsCredentials(orgId, provider);
    if (!credentials) {
      lastError ??= new ServiceUnavailableError(
        `No comms credentials configured for org (${provider ?? "default"})`,
      );
      continue;
    }

    deps.onProvider?.(credentials.provider);
    try {
      const sent = await sendOnce(credentials, row);
      if (provider) await deps.breaker?.reset(orgId, provider);
      return sent;
    } catch (err) {
      lastError = err;
      if (isRetryableProviderError(err)) {
        // Retry the same message on the next provider, not just the next attempt.
        if (provider) await deps.breaker?.recordFailure(orgId, provider);
        continue;
      }
      // Permanent (a 4xx): a second provider would reject it the same way.
      throw err;
    }
  }

  throw lastError ?? new ServiceUnavailableError("No provider could deliver the message");
}
