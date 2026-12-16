import { and, asc, eq, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
// The shape is a kernel port (SRV-C-08): the guard asks for these fields, and this adapter's rows must satisfy them. Re-exported for the domain's own callers.
import type { RegisteredAgentRow } from "../../../kernel/auth/agent-registry-resolver";
import { NotFoundError, ValidationError } from "../../../kernel/errors/domain-error";
import type { AgentRegistryPageRequest } from "../pagination";
import { agentTokenGrants, registeredAgents } from "../schema";

export type { RegisteredAgentRow };

function normalizeSlug(raw: string): string {
  const slug = raw.trim().toLowerCase();
  if (!slug) throw new ValidationError("slug", "Invalid slug");
  return slug;
}

function rowToDto(row: typeof registeredAgents.$inferSelect): RegisteredAgentRow {
  const tools = row.allowedTools;
  return {
    id: row.id,
    orgId: row.orgId,
    slug: row.slug,
    label: row.label,
    ownerUserId: row.ownerUserId,
    zitadelAgentUserId: row.zitadelAgentUserId ?? null,
    allowedTools: Array.isArray(tools)
      ? tools.filter((entry): entry is string => typeof entry === "string")
      : [],
    agentType: row.agentType ?? null,
    createdAt: row.created_at,
  };
}

export interface AgentTokenGrantRow {
  jti: string;
  agentId: string;
  subjectUserId: string;
  permissions: string[];
  expiresAt: Date;
}

export function createAgentRegistryStorage(db: Database) {
  return {
    async create(input: {
      orgId: string;
      slug: string;
      label: string;
      ownerUserId: string;
      allowedTools?: string[];
      agentType?: string | null;
    }): Promise<RegisteredAgentRow> {
      const slug = normalizeSlug(input.slug);
      const [row] = await db
        .insert(registeredAgents)
        .values({
          orgId: input.orgId,
          slug,
          label: input.label.trim() || slug,
          ownerUserId: input.ownerUserId,
          allowedTools: input.allowedTools ?? [],
          agentType: input.agentType ?? null,
        })
        .returning();
      if (!row) throw new ValidationError("slug", "Failed to create agent");
      return rowToDto(row);
    },

    /**
     * Return at most `limit + 1` rows in `slug ASC, id ASC` order, strictly after the keyset position.
     * The id tie-break is part of the order even though `(org_id, slug)` is unique: the cursor contract
     * requires a unique total order, and the store must not sort in JS after an unbounded read.
     */
    async list(
      orgId: string,
      page: AgentRegistryPageRequest,
      filter: { ownerUserId?: string } = {},
    ): Promise<RegisteredAgentRow[]> {
      const conditions = [eq(registeredAgents.orgId, orgId)];
      if (filter.ownerUserId) {
        conditions.push(eq(registeredAgents.ownerUserId, filter.ownerUserId));
      }
      if (page.position) {
        conditions.push(
          sql`(${registeredAgents.slug}, ${registeredAgents.id}) > (${page.position[0]}, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select()
        .from(registeredAgents)
        .where(and(...conditions))
        .orderBy(asc(registeredAgents.slug), asc(registeredAgents.id))
        .limit(page.limit + 1);
      return rows.map(rowToDto);
    },

    async findById(orgId: string, id: string): Promise<RegisteredAgentRow | null> {
      const [row] = await db
        .select()
        .from(registeredAgents)
        .where(and(eq(registeredAgents.orgId, orgId), eq(registeredAgents.id, id)))
        .limit(1);
      return row ? rowToDto(row) : null;
    },

    async findByZitadelAgentUserId(
      orgId: string,
      zitadelAgentUserId: string,
    ): Promise<RegisteredAgentRow | null> {
      const [row] = await db
        .select()
        .from(registeredAgents)
        .where(
          and(
            eq(registeredAgents.orgId, orgId),
            eq(registeredAgents.zitadelAgentUserId, zitadelAgentUserId),
          ),
        )
        .limit(1);
      return row ? rowToDto(row) : null;
    },

    async findBySlug(orgId: string, slug: string): Promise<RegisteredAgentRow | null> {
      const normalized = normalizeSlug(slug);
      const [row] = await db
        .select()
        .from(registeredAgents)
        .where(and(eq(registeredAgents.orgId, orgId), eq(registeredAgents.slug, normalized)))
        .limit(1);
      return row ? rowToDto(row) : null;
    },

    async setZitadelAgentUserId(
      orgId: string,
      id: string,
      zitadelAgentUserId: string,
    ): Promise<void> {
      await db
        .update(registeredAgents)
        .set({ zitadelAgentUserId })
        .where(and(eq(registeredAgents.orgId, orgId), eq(registeredAgents.id, id)));
    },

    async createTokenGrant(input: {
      jti: string;
      orgId: string;
      agentId: string;
      subjectUserId: string;
      permissions: string[];
      expiresAt: Date;
    }): Promise<void> {
      await db.insert(agentTokenGrants).values(input).onConflictDoNothing();
    },

    async findTokenGrant(orgId: string, jti: string): Promise<AgentTokenGrantRow | null> {
      const [row] = await db
        .select()
        .from(agentTokenGrants)
        .where(and(eq(agentTokenGrants.orgId, orgId), eq(agentTokenGrants.jti, jti)))
        .limit(1);
      // Expired rows are returned so the guard can answer "expired" (401, re-mint) instead of "forbidden"
      // (403, looks like a permission problem).
      if (!row) return null;
      return {
        jti: row.jti,
        agentId: row.agentId,
        subjectUserId: row.subjectUserId,
        permissions: Array.isArray(row.permissions)
          ? row.permissions.filter((entry): entry is string => typeof entry === "string")
          : [],
        expiresAt: row.expiresAt,
      };
    },

    async deleteTokenGrants(orgId: string, agentId: string): Promise<void> {
      await db
        .delete(agentTokenGrants)
        .where(and(eq(agentTokenGrants.orgId, orgId), eq(agentTokenGrants.agentId, agentId)));
    },

    async delete(orgId: string, id: string): Promise<void> {
      const existing = await this.findById(orgId, id);
      if (!existing) throw new NotFoundError("Agent", id);
      await db
        .delete(registeredAgents)
        .where(and(eq(registeredAgents.orgId, orgId), eq(registeredAgents.id, id)));
    },
  };
}

export type AgentRegistryStorage = ReturnType<typeof createAgentRegistryStorage>;
