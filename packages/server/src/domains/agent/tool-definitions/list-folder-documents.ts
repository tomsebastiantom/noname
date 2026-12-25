import { z } from "zod";
import type { AuthorizationPort } from "../../../kernel/auth/ports";
import type { DocumentDTO, DocumentStorage } from "../../../kernel/documents/ports";
import type { AgentRunContext } from "../context";
import { agentCanViewCollection } from "../scope";
import { defineAgentTool } from "./definition";

function summarizeListItem(doc: DocumentDTO) {
  const title =
    typeof doc.data.title === "string"
      ? doc.data.title
      : typeof doc.data.name === "string"
        ? doc.data.name
        : undefined;

  return {
    id: doc.id,
    type: doc.type,
    key: doc.key,
    status: doc.status,
    segment: doc.segment,
    updatedAt: doc.updatedAt.toISOString(),
    title,
  };
}

export function createListFolderDocumentsDefinition(
  deps: {
    storage: Pick<DocumentStorage, "findCollectionIdBySlug" | "listDocuments">;
    authorization: AuthorizationPort;
    runContext: AgentRunContext | null;
  },
  orgId: string,
) {
  return defineAgentTool({
    id: "listFolderDocuments",
    description:
      "List CMS documents in a folder (content collection slug) for the current organization",
    effect: "read" as const,
    inputSchema: z.object({
      folderSlug: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-z0-9-]+$/),
      type: z.string().trim().min(1).max(64).optional(),
      status: z.enum(["draft", "published", "archived"]).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    execute: async ({ folderSlug, type, status, limit }) => {
      const agentSlug = deps.runContext?.agentSlug;
      if (!agentSlug) {
        return { allowed: false, reason: "missing_agent_context", folderSlug };
      }

      const allowed = await agentCanViewCollection(
        deps.authorization,
        agentSlug,
        orgId,
        folderSlug,
        deps.runContext?.onBehalfOf,
      );
      if (!allowed) {
        return { allowed: false, reason: "forbidden", folderSlug };
      }

      const collectionId = await deps.storage.findCollectionIdBySlug(orgId, folderSlug);
      if (!collectionId) {
        return {
          found: false,
          folderSlug,
          documents: [] as ReturnType<typeof summarizeListItem>[],
        };
      }

      const rows = await deps.storage.listDocuments(orgId, {
        collectionId,
        type,
        status,
      });

      const resolvedLimit = limit ?? 50;
      const documents = rows.slice(0, resolvedLimit).map(summarizeListItem);

      return {
        found: true,
        folderSlug,
        collectionId,
        count: documents.length,
        documents,
      };
    },
  });
}
