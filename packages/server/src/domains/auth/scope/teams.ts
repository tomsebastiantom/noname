import type { CursorPage } from "@noname/contracts";
import { type CursorCodec, pageFromRows } from "../../../kernel/http/pagination";
import {
  AUTH_SCOPE_TEAMS_CURSOR_KIND,
  AUTH_TEAM_MEMBERS_CURSOR_KIND,
  authScopeCatalogFingerprint,
  authTeamMembersFingerprint,
  pageSortedRows,
} from "../pagination";
import type { AuthPageWindow, TeamMemberEntry } from "../ports";
import type { ScopeDeps } from "./deps";
import {
  assertTeamSlotRole,
  ensureTeamExists,
  revokeAllTeamTuples,
  scopedId,
  slugOrThrow,
} from "./helpers";

export async function loadTeamMembers(
  deps: ScopeDeps,
  orgId: string,
  team: string,
): Promise<TeamMemberEntry[]> {
  const teamSlug = slugOrThrow(team, "team");
  await ensureTeamExists(deps.teams, orgId, teamSlug);
  const teamId = scopedId(orgId, teamSlug);
  const [editorUsers, publisherUsers] = await Promise.all([
    deps.tupleReader.listDirectUserEditors("Team", teamId),
    deps.tupleReader.listDirectUserPublishers("Team", teamId),
  ]);
  const memberMap = new Map<string, TeamMemberEntry>();
  for (const user of editorUsers) {
    let entry = memberMap.get(user.id);
    if (!entry) {
      entry = { userId: user.id, editors: false, publishers: false };
      memberMap.set(user.id, entry);
    }
    entry.editors = true;
  }
  for (const user of publisherUsers) {
    let entry = memberMap.get(user.id);
    if (!entry) {
      entry = { userId: user.id, editors: false, publishers: false };
      memberMap.set(user.id, entry);
    }
    entry.publishers = true;
  }
  return [...memberMap.values()].sort((a, b) => a.userId.localeCompare(b.userId));
}

export function createTeamOps(deps: ScopeDeps, cursorCodec: CursorCodec) {
  return {
    async listTeamsPage(
      orgId: string,
      page: AuthPageWindow,
    ): Promise<CursorPage<{ slug: string; label: string }>> {
      const rows = await deps.teams.listTeamsPage(orgId, {
        limit: page.limit,
        afterSlug: page.position?.[0] ?? null,
      });
      // The adapter returns at most limit+1 rows already in C-collated slug order after the cursor.
      return pageFromRows(rows.slice(0, page.limit + 1), page.limit, (row) => [row.slug], {
        codec: cursorCodec,
        kind: AUTH_SCOPE_TEAMS_CURSOR_KIND,
        fingerprint: authScopeCatalogFingerprint("teams"),
      });
    },

    async createTeam(orgId: string, slug: string, label: string): Promise<void> {
      const normalized = slugOrThrow(slug, "slug");
      const trimmedLabel = label.trim() || normalized;
      await deps.teams.upsertTeam(orgId, normalized, trimmedLabel);
    },

    async deleteTeam(orgId: string, slug: string): Promise<void> {
      const teamSlug = slugOrThrow(slug, "team");
      await ensureTeamExists(deps.teams, orgId, teamSlug);
      await revokeAllTeamTuples(deps.tupleReader, deps.tupleWriter, orgId, teamSlug);
      await deps.teams.deleteTeam(orgId, teamSlug);
    },

    async grantTeamEditor(orgId: string, team: string, userId: string): Promise<void> {
      const teamSlug = slugOrThrow(team, "team");
      await assertTeamSlotRole(deps.resolveUserStaffRole, orgId, userId, "editors");
      await deps.tupleWriter.grant({
        namespace: "Team",
        objectId: scopedId(orgId, teamSlug),
        relation: "editors",
        subject: { type: "User", id: userId },
      });
    },

    async revokeTeamEditor(orgId: string, team: string, userId: string): Promise<void> {
      const teamSlug = slugOrThrow(team, "team");
      await deps.tupleWriter.revoke({
        namespace: "Team",
        objectId: scopedId(orgId, teamSlug),
        relation: "editors",
        subject: { type: "User", id: userId },
      });
    },

    async grantTeamPublisher(orgId: string, team: string, userId: string): Promise<void> {
      const teamSlug = slugOrThrow(team, "team");
      await assertTeamSlotRole(deps.resolveUserStaffRole, orgId, userId, "publishers");
      await deps.tupleWriter.grant({
        namespace: "Team",
        objectId: scopedId(orgId, teamSlug),
        relation: "publishers",
        subject: { type: "User", id: userId },
      });
    },

    async revokeTeamPublisher(orgId: string, team: string, userId: string): Promise<void> {
      const teamSlug = slugOrThrow(team, "team");
      await deps.tupleWriter.revoke({
        namespace: "Team",
        objectId: scopedId(orgId, teamSlug),
        relation: "publishers",
        subject: { type: "User", id: userId },
      });
    },

    async listTeamMembers(orgId: string, team: string): Promise<TeamMemberEntry[]> {
      return loadTeamMembers(deps, orgId, team);
    },

    async listTeamMembersPage(
      orgId: string,
      team: string,
      page: AuthPageWindow,
    ): Promise<CursorPage<TeamMemberEntry>> {
      const rows = await loadTeamMembers(deps, orgId, team);
      return pageSortedRows(rows, page, (row) => [row.userId], {
        codec: cursorCodec,
        kind: AUTH_TEAM_MEMBERS_CURSOR_KIND,
        fingerprint: authTeamMembersFingerprint(team),
      });
    },
  };
}
