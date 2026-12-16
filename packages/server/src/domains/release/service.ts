import { ConflictError, NotFoundError } from "../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import {
  RELEASES_CURSOR_KIND,
  releaseCursorCodec,
  releaseListFingerprint,
} from "./pagination";
import type { CreateReleaseInput, ReleaseDTO, ReleaseService, ReleaseStore } from "./ports";
import { validateCreateRelease } from "./validation";

export function createReleaseService(
  store: ReleaseStore,
  options: {
    /**
     * Called with the full release (artifacts included) immediately before `building → ready`.
     *
     * Ordering is deliberate: the attestation is written first. A build record for a release that then
     * failed to transition is truthful — "this was assembled" — while a `ready` release with no record
     * is exactly the gap the integrity work exists to close.
     */
    attest?: (release: ReleaseDTO) => Promise<unknown>;
    /** Fixed-key cursor codec for tests; otherwise resolved lazily from the deployment env. */
    cursorCodec?: CursorCodec;
  } = {},
): ReleaseService {
  const get = async (orgId: string, id: string): Promise<ReleaseDTO> => {
    const release = await store.findById(orgId, id);
    if (!release) throw new NotFoundError("Release", id);
    return release;
  };

  return {
    async create(orgId, input: CreateReleaseInput, createdBy) {
      validateCreateRelease(input);
      return store.create(orgId, input, createdBy);
    },

    get,

    getAnyOrg: async (id) => {
      const release = await store.findByIdAnyOrg(id);
      if (!release) throw new NotFoundError("Release", id);
      return release;
    },

    list: (orgId) => store.list(orgId),

    async listPage(orgId, page) {
      const rows = await store.listPage(orgId, page);
      const result = pageFromRows(
        rows,
        page.limit,
        (row) => [row.cursorCreatedAt, row.id] as const,
        {
          codec: options.cursorCodec ?? releaseCursorCodec(),
          kind: RELEASES_CURSOR_KIND,
          fingerprint: releaseListFingerprint(),
        },
      );
      return {
        items: result.items.map(({ cursorCreatedAt: _cursor, ...row }) => row),
        nextCursor: result.nextCursor,
      };
    },

    /**
     * `building → ready`. Only a ready release may be promoted or pointed at; the transition is one-way
     * here, and retirement is a later operation. Calling it twice is a conflict, not a silent no-op.
     */
    async markReady(orgId, id) {
      const release = await get(orgId, id);
      if (release.state !== "building") {
        throw new ConflictError(`Release ${id} is already ${release.state}`, {
          id,
          state: release.state,
        });
      }
      if (options.attest) {
        await options.attest(release);
      }
      return store.updateState(orgId, id, "ready");
    },
  };
}
