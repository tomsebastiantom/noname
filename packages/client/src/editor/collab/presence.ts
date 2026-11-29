/**
 * Client side of the collaborative-presence protocol. The wire types, parsers and serializers live in
 * `@noname/documents` (debt R3: one owner); this module adds the presentation helpers that are
 * genuinely client-only.
 */
import type { CollabPeerPresence } from "@noname/documents";

export {
  type CollabAgentTaskServerMessage,
  type CollabPeerPresence,
  type CollabPresenceClientMessage,
  type CollabPresenceServerMessage,
  type CollabPresenceUpdate,
  parseCollabAgentTaskServerMessage,
  parseCollabPresenceServerMessage,
  serializeCollabPresenceClientMessage,
} from "@noname/documents";

const PEER_HUES = [210, 150, 30, 280, 0, 180, 330, 60];

export function peerPresenceColor(
  peerId: string,
  peerKind: CollabPeerPresence["peerKind"] = "human",
): string {
  if (peerKind === "agent") {
    return "hsl(270 65% 50%)";
  }
  let index = 0;
  for (let i = 0; i < peerId.length; i += 1) {
    index = (index + peerId.charCodeAt(i) * 17) % PEER_HUES.length;
  }
  return `hsl(${PEER_HUES[index]} 70% 45%)`;
}

export function remoteCollabPeers(
  peers: CollabPeerPresence[],
  selfPeerId: string | null,
  selfUserId: string | null = null,
): CollabPeerPresence[] {
  return peers.filter((peer) => {
    if (selfPeerId && peer.peerId === selfPeerId) return false;
    // Same account in another tab - still syncs via Automerge, not shown as an extra person.
    if (selfUserId && peer.peerKind === "human" && peer.userId === selfUserId) return false;
    return true;
  });
}

export {
  COLLAB_AGENT_FALLBACK,
  COLLAB_HUMAN_FALLBACK,
  formatCollabPeerLabel,
} from "./collab-peer-display";
