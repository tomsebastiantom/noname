import type { TenantSettingsService } from "../../../kernel/documents/ports";
import type { CommsChannel } from "../contacts";

/**
 * The trigger → template → channel policy (RFC-COMMS-004 §3), extracted from `outbound.ts` as the first slice of `SRV-CM-05` step 2.
 *
 * These three functions are the policy that had no home: which template a trigger resolves to, and which channels a message goes out on by
 * default. Pure reads over tenant settings, so they are unit-tested here instead of through the send path.
 */

export type CommsTriggerMap = Record<string, { templateId?: string; channels?: CommsChannel[] }>;

export function readTriggerMap(integrations: Record<string, unknown>): CommsTriggerMap {
  const comms = integrations.comms;
  if (!comms || typeof comms !== "object") return {};
  const triggers = (comms as { triggers?: unknown }).triggers;
  if (!triggers || typeof triggers !== "object" || Array.isArray(triggers)) return {};
  return triggers as CommsTriggerMap;
}

export async function resolveTemplateId(
  tenantSettings: Pick<TenantSettingsService, "get"> | undefined,
  orgId: string,
  trigger: string,
): Promise<string> {
  if (tenantSettings) {
    const settings = await tenantSettings.get(orgId);
    const mapped = readTriggerMap(settings.integrations as Record<string, unknown>)[trigger]
      ?.templateId;
    if (mapped) return mapped;
  }
  return trigger;
}

export function resolveChannels(
  integrations: Record<string, unknown> | undefined,
  trigger: string,
): CommsChannel[] {
  const mapped = integrations ? readTriggerMap(integrations)[trigger]?.channels : undefined;
  if (mapped && mapped.length > 0) return mapped;
  return ["email"];
}
