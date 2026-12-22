import { ConflictError, NotFoundError } from "../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import { currentRequestId } from "../../kernel/http/request-context";
import type { EvidenceService } from "../evidence/ports";
import { auditActorType } from "./audit-actor";
import type { ReleasePromotionGate } from "./gate-service";
import { assertMigrationsPromotable } from "./migration-policy";
import {
  RELEASE_CHANNELS_CURSOR_KIND,
  releaseChannelListFingerprint,
  releaseCursorCodec,
} from "./pagination";
import type { ApprovalHook } from "./pointer-service";
import type { ChannelService, ChannelStore, ReleaseChannelDTO, ReleaseService } from "./ports";

/**
 * D3 — tenant rings.
 *
 * A channel is one row; moving it moves every tenant whose pointer names it. The release must be ready and pass
 * the D16 migration gate, exactly like a direct tenant promotion. Evidence records one move per ring.
 */
export function createChannelService(
  store: ChannelStore,
  releases: ReleaseService,
  evidence?: EvidenceService,
  approve?: ApprovalHook,
  promotionGate?: ReleasePromotionGate,
  cursorCodec?: CursorCodec,
): ChannelService {
  const get = async (orgId: string, channel: string): Promise<ReleaseChannelDTO> => {
    const existing = await store.get(orgId, channel);
    if (!existing) throw new NotFoundError("ReleaseChannel", `${orgId}/${channel}`);
    return existing;
  };

  return {
    list: (orgId) => store.list(orgId),
    async listPage(orgId, page) {
      const rows = await store.listPage(orgId, page);
      return pageFromRows(rows, page.limit, (row) => [row.channel, row.id] as const, {
        codec: cursorCodec ?? releaseCursorCodec(),
        kind: RELEASE_CHANNELS_CURSOR_KIND,
        fingerprint: releaseChannelListFingerprint(),
      });
    },
    get,

    async activate(orgId, channel, releaseId, actor) {
      const release = await releases.get(orgId, releaseId);
      if (release.state !== "ready") {
        throw new ConflictError(
          `Release ${releaseId} is ${release.state}; only a ready release can move a channel`,
          { id: releaseId, state: release.state },
        );
      }

      const current = await store.get(orgId, channel);
      if (current?.releaseId === releaseId) return current;

      assertMigrationsPromotable(release);

      // A ring move is a promotion for every tenant in it, so it is gated by the same decision as a direct move.
      const certified = promotionGate
        ? await promotionGate({ releaseOrgId: release.orgId, releaseId: release.id })
        : null;

      // A ring move is an approval for every tenant following that ring; it is recorded against the
      // release, so the question "who moved the early ring to 1.4.1?" has an answer independent of logs.
      if (approve) {
        await approve({
          releaseOrgId: release.orgId,
          releaseId,
          checksVersion: release.checksVersion,
          actorId: actor,
          target: { kind: "channel", name: channel },
          ...(certified?.evidenceId ? { gateEvidenceId: certified.evidenceId } : {}),
        });
      }

      const updated = await store.set(orgId, channel, releaseId, current?.releaseId ?? null, actor);
      await recordChannel(evidence, {
        orgId,
        channel,
        from: current?.releaseId ?? null,
        to: releaseId,
        actor,
        rollback: false,
      });
      return updated;
    },

    async rollback(orgId, channel, actor) {
      const current = await get(orgId, channel);
      if (!current.previousReleaseId) {
        throw new ConflictError(`Channel ${channel} has no previous release to roll back to`, {
          channel,
        });
      }

      const updated = await store.set(
        orgId,
        channel,
        current.previousReleaseId,
        current.releaseId,
        actor,
      );
      await recordChannel(evidence, {
        orgId,
        channel,
        from: current.releaseId,
        to: current.previousReleaseId,
        actor,
        rollback: true,
      });
      return updated;
    },
  };
}

async function recordChannel(
  evidence: EvidenceService | undefined,
  input: {
    orgId: string;
    channel: string;
    from: string | null;
    to: string;
    actor: string;
    rollback: boolean;
  },
): Promise<void> {
  if (!evidence) return;
  await evidence.audit({
    orgId: input.orgId,
    action: "platform.release.channel_moved",
    actorType: auditActorType(input.actor),
    actorId: input.actor,
    subjectType: "platform.release_channel",
    subjectId: input.channel,
    reason: input.rollback ? "rollback" : undefined,
    metadata: {
      channel: input.channel,
      from: input.from,
      to: input.to,
      releaseId: input.to,
      rollback: input.rollback,
      requestId: currentRequestId(),
    },
    correlationId: `${input.orgId}:${input.channel}:${input.to}`,
    idempotencyKey: `channel_moved:${input.orgId}:${input.channel}:${input.from ?? "none"}:${input.to}`,
  });
}
