import { PERMISSIONS } from "@noname/auth";
import { z } from "zod";
import type { ContentDocumentService, DocumentStorage } from "../../../../kernel/documents/ports";
import type { AgentRunContext } from "../../context";
import { agentCapabilityDeclaration } from "../declaration";
import { AGENT_READ_ROW_CAP, authorizeRead, clampReadLimit, refuse } from "../read-policy";

/**
 * AR-B2: the capability contract for the old `readContentInventory` tool.
 *
 * The capability is registered only in the run-local agent catalogue (exposure `internal`);
 * the handler keeps the actor-grant check and the row/locale caps of the original tool. The
 * same actor-grant decision is also declared as the seam `authorize`, so the capability audit
 * records a denied call truthfully and no denied read can be mistaken for an allowed one.
 */
export const READ_CONTENT_INVENTORY_CAPABILITY = {
  name: "documents.content.inventory",
  kind: "query",
  permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
  effect: "read",
  exposure: "internal",
  approval: "none",
  description:
    "List this tenant's content entries of one registered content type (ids, keys, status, locales), optionally narrowed by a text query. The optional locale argument is not a filter: it annotates each entry with hasLocale for that locale and is refused when the tenant does not enable it. This tool takes the type as input and does not enumerate content types; if the prompt's tenant vocabulary block is absent or lacks the type, say the vocabulary could not be loaded and ask which registered type to use instead of inventing one",
} as const;

export const readContentInventoryInput = z.object({
  type: z.string().trim().min(1).max(64),
  query: z.string().trim().min(1).max(200).optional(),
  locale: z.string().trim().min(1).max(16).optional(),
  limit: z.number().int().min(1).max(AGENT_READ_ROW_CAP).optional(),
});

export interface ReadContentInventoryDeps {
  content: Pick<ContentDocumentService, "findByType" | "search">;
  documents: Pick<DocumentStorage, "getTenantSettings">;
}

export interface ReadContentInventoryScope {
  orgId: string;
  runContext: AgentRunContext | null;
}

/** The legacy refusal shape for a seam authorization denial on this capability. */
export function readContentInventoryAuthorizationRefusal(
  scope: ReadContentInventoryScope,
): Record<string, unknown> {
  return (
    authorizeRead(scope, PERMISSIONS.CONTENT_DRAFT_WRITE, "readContentInventory") ?? {
      allowed: false,
      reason: "forbidden",
      tool: "readContentInventory",
      permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
    }
  );
}

/** The tenant locales, read once per inventory call: what "missing the target locale" is measured against. */
async function tenantLocales(
  deps: Pick<ReadContentInventoryDeps, "documents">,
  orgId: string,
): Promise<string[]> {
  const settings = await deps.documents.getTenantSettings(orgId);
  return settings?.locales ?? ["en-US"];
}

/** Which locales one content entry actually carries, across its localizable fields. */
function localesIn(data: Record<string, unknown>): string[] {
  const locales = new Set<string>();
  for (const value of Object.values(data)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const key of Object.keys(value as Record<string, unknown>)) {
        if (/^[a-z]{2}(?:-[A-Z]{2})?$/.test(key)) locales.add(key);
      }
    }
  }
  return [...locales].sort();
}

export function createReadContentInventoryHandler(
  deps: ReadContentInventoryDeps,
  scope: ReadContentInventoryScope,
) {
  const orgId = scope.orgId;
  return async (raw: unknown) => {
    const { type, query, locale, limit } = readContentInventoryInput.parse(raw);
    const denied = authorizeRead(scope, PERMISSIONS.CONTENT_DRAFT_WRITE, "readContentInventory");
    if (denied) return denied;

    const [entries, locales] = await Promise.all([
      query
        ? deps.content.search(orgId, type, query)
        : deps.content.findByType(orgId, type, { limit: clampReadLimit(limit) }),
      // `locale` does not filter rows: it only annotates each returned entry with `hasLocale`. A locale the
      // tenant disabled is a mistake worth naming, not a silently empty list.
      tenantLocales(deps, orgId),
    ]);
    if (locale && !locales.includes(locale)) {
      return refuse("locale_not_enabled", { locale, enabledLocales: locales });
    }

    const clamped = clampReadLimit(limit);
    const rows = entries.slice(0, clamped).map((entry) => {
      const present = localesIn(entry.data);
      return {
        id: entry.id,
        key: entry.key,
        type: entry.type,
        status: entry.status,
        segment: entry.segment,
        locales: present,
        ...(locale ? { hasLocale: present.includes(locale) } : {}),
        updatedAt: entry.updatedAt.toISOString(),
      };
    });

    return {
      found: rows.length > 0,
      type,
      count: rows.length,
      truncated: entries.length > rows.length,
      enabledLocales: locales,
      entries: rows,
    };
  };
}

export function createReadContentInventoryCapability(
  deps: ReadContentInventoryDeps,
  scope: ReadContentInventoryScope,
): ReturnType<typeof agentCapabilityDeclaration> {
  const handler = createReadContentInventoryHandler(deps, scope);
  return agentCapabilityDeclaration(
    {
      ...READ_CONTENT_INVENTORY_CAPABILITY,
      authorize: async () =>
        authorizeRead(scope, PERMISSIONS.CONTENT_DRAFT_WRITE, "readContentInventory") === null,
    },
    readContentInventoryInput,
    (input) => handler(input),
  );
}
