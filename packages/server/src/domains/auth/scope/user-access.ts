import type { CursorPage, TeamUserAccessEntry } from "@noname/contracts";
import type { CursorCodec } from "../../../kernel/http/pagination";
import {
  AUTH_USER_ACCESS_COLLECTION_RANK,
  AUTH_USER_ACCESS_CURSOR_KIND,
  AUTH_USER_ACCESS_TEAM_RANK,
  authUserAccessFingerprint,
  pageSortedRows,
} from "../pagination";
import type { AuthPageWindow } from "../ports";
import { loadCollectionTeamBindings } from "./bindings";
import type { ScopeDeps } from "./deps";
import { loadTeamMembers } from "./teams";

/**
 * A person's read-only content-access summary, as one stable keyed stream.
 *
 * The summary is derived from the same authoritative catalog + Keto tuples the scope page lists,
 * then ordered teams first, collections second, each by `slug`. The cursor carries the ranked kind
 * plus slug and binds the target userId so one person's position cannot be replayed against another
 * person's summary.
 */
export function createUserAccessOps(deps: ScopeDeps, cursorCodec: CursorCodec) {
  return {
    async listUserAccessPage(
      orgId: string,
      userId: string,
      page: AuthPageWindow,
    ): Promise<CursorPage<TeamUserAccessEntry>> {
      const teams = await deps.teams.listTeams(orgId);
      const memberTeams: { slug: string; label: string }[] = [];
      for (const team of teams) {
        const members = await loadTeamMembers(deps, orgId, team.slug);
        if (members.some((member) => member.userId === userId)) {
          memberTeams.push({ slug: team.slug, label: team.label });
        }
      }
      const teamSlugs = new Set(memberTeams.map((team) => team.slug));
      const bindings = await loadCollectionTeamBindings(deps, orgId);
      const collectionSlugs = new Set(
        bindings
          .filter((binding) => teamSlugs.has(binding.team))
          .map((binding) => binding.collection),
      );
      const collections = (await deps.teams.listCollections(orgId)).filter((collection) =>
        collectionSlugs.has(collection.slug),
      );

      const entries: TeamUserAccessEntry[] = [
        ...memberTeams.map((team) => ({
          kind: "team" as const,
          slug: team.slug,
          label: team.label,
        })),
        ...collections.map((collection) => ({
          kind: "collection" as const,
          id: collection.id,
          slug: collection.slug,
          label: collection.label,
          parentId: collection.parentId,
        })),
      ];

      return pageSortedRows(
        entries,
        page,
        (entry) => [
          entry.kind === "team" ? AUTH_USER_ACCESS_TEAM_RANK : AUTH_USER_ACCESS_COLLECTION_RANK,
          entry.slug,
        ],
        {
          codec: cursorCodec,
          kind: AUTH_USER_ACCESS_CURSOR_KIND,
          fingerprint: authUserAccessFingerprint(userId),
        },
      );
    },
  };
}
