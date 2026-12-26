import type { DocHandle } from "@automerge/automerge-repo/slim";
import type { Spec } from "@json-render/core";
import { type AutomergeSpecDoc, applyLocalSpecToDraft } from "@noname/collab";
import { specValueEqual } from "@noname/collab/spec-equal";
import { useCallback, useEffect, useRef, useState } from "react";
import { sessionUserId } from "../../auth/session";
import { ApiFailureError } from "../../lib/api";
import { awaitCollabDocHandle } from "./await-collab-doc-handle";
import { layoutCollabWsUrl, mintLayoutCollabTicket } from "./collab-api";
import { collabHumanDisplayName } from "./collab-display-name";
import { CollabDocumentUnavailableError } from "./collab-errors";
import type { LayoutAgentActivity } from "./collab-peer-display";
import { resolveLayoutCollabDocumentId } from "./layout-collab-document-id";
import { getLayoutCollabRepo } from "./layout-collab-repo";
import { LayoutCollabWsAdapter } from "./layout-collab-ws-adapter";
import {
  type CollabPeerPresence,
  type CollabPresenceUpdate,
  parseCollabAgentTaskServerMessage,
  parseCollabPresenceServerMessage,
  remoteCollabPeers,
  serializeCollabPresenceClientMessage,
} from "./presence";

const RECONNECT_DELAYS_MS = [500, 1_500, 4_000] as const;
const POST_CONNECT_SYNC_MS = 400;

function applySpecToHandle(handle: DocHandle<Spec>, prev: Spec | null, next: Spec): void {
  handle.change((draft) => {
    // A json-render `Spec` is an interface, so it cannot be cast to the protocol's index-signature
    // doc type directly; the protocol mutates the draft as JSON either way.
    applyLocalSpecToDraft(draft as unknown as AutomergeSpecDoc, prev, next);
  });
}

/** automerge-repo has no whenSynced(); wait briefly for first peer merge after WS ready. */
async function waitForPostConnectSync(handle: DocHandle<Spec>): Promise<void> {
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      handle.off("change", onUpdate);
      handle.off("heads-changed", onUpdate);
      clearTimeout(timer);
      resolve();
    };
    const onUpdate = () => done();
    const timer = setTimeout(done, POST_CONNECT_SYNC_MS);
    handle.on("change", onUpdate);
    handle.on("heads-changed", onUpdate);
  });
}

export function useLayoutCollab({
  enabled,
  layoutDocumentId,
  initialSpec,
  onRemoteSpec,
}: {
  enabled: boolean;
  layoutDocumentId: string | null;
  initialSpec: Spec | null;
  onRemoteSpec: (next: Spec) => void;
}) {
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [selfPeerId, setSelfPeerId] = useState<string | null>(null);
  const [peers, setPeers] = useState<CollabPeerPresence[]>([]);
  const [agentTaskActivity, setAgentTaskActivity] = useState<LayoutAgentActivity | null>(null);
  const handleRef = useRef<DocHandle<Spec> | null>(null);
  const adapterRef = useRef<LayoutCollabWsAdapter | null>(null);
  const lastSpecRef = useRef<Spec | null>(null);
  const pendingLocalSpecRef = useRef<Spec | null>(null);
  const applyingRemoteRef = useRef(false);
  const applyingLocalRef = useRef(false);
  const lastPresenceRef = useRef<CollabPresenceUpdate>({
    selectedElementId: null,
    cursorX: null,
    cursorY: null,
  });
  const onRemoteSpecRef = useRef(onRemoteSpec);
  const initialSpecRef = useRef(initialSpec);
  onRemoteSpecRef.current = onRemoteSpec;
  initialSpecRef.current = initialSpec;

  useEffect(() => {
    if (!enabled || !layoutDocumentId || !initialSpecRef.current) {
      setConnected(false);
      setUnavailable(false);
      setSelfPeerId(null);
      setPeers([]);
      setAgentTaskActivity(null);
      pendingLocalSpecRef.current = null;
      return;
    }

    let cancelled = false;
    let connectionAttempt = 0;
    let reconnectAttempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let sentJoinPresence = false;
    lastSpecRef.current = initialSpecRef.current;

    const clearReconnectTimer = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (cancelled) return;
      const delayMs =
        RECONNECT_DELAYS_MS.at(Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)) ??
        RECONNECT_DELAYS_MS.at(-1)!;
      reconnectAttempt += 1;
      clearReconnectTimer();
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connectSession();
      }, delayMs);
    };

    const teardownSession = (expectedAdapter?: LayoutCollabWsAdapter) => {
      const adapter = adapterRef.current;
      if (expectedAdapter && adapter !== expectedAdapter) return;
      handleRef.current = null;
      adapterRef.current = null;
      if (adapter) {
        // A queued close/error from a removed adapter must not reach the UI or the repo.
        adapter.onConnectionChange = null;
        adapter.onPresenceMessage = null;
        // Detach from the shared repo. disconnect() emits peer-disconnected,
        // clearing the server peer mapping so the next adapter can claim it.
        getLayoutCollabRepo().networkSubsystem.removeNetworkAdapter(adapter);
      }
    };

    const sendJoinPresence = (adapter: LayoutCollabWsAdapter) => {
      if (sentJoinPresence || cancelled) return;
      sentJoinPresence = true;
      adapter.sendPresence(
        serializeCollabPresenceClientMessage({
          type: "presence",
          peerKind: "human",
          displayName: collabHumanDisplayName(),
          selectedElementId: null,
          cursorX: null,
          cursorY: null,
        }),
      );
    };

    const connectSession = async () => {
      if (cancelled) return;
      const attempt = ++connectionAttempt;
      const isCurrentAttempt = () => !cancelled && attempt === connectionAttempt;
      sentJoinPresence = false;
      teardownSession();
      if (!isCurrentAttempt()) return;

      let adapter: LayoutCollabWsAdapter | null = null;
      try {
        const { ticket } = await mintLayoutCollabTicket(layoutDocumentId);
        if (!isCurrentAttempt()) return;

        const created = new LayoutCollabWsAdapter(layoutCollabWsUrl(ticket));
        adapter = created;
        adapterRef.current = created;
        created.onConnectionChange = (isConnected, close) => {
          if (cancelled || adapterRef.current !== created) return;
          setConnected(isConnected);
          if (!isConnected) {
            setSelfPeerId(null);
            if (close?.code === 1000) return;
            if (close?.code === 4000 || close?.code === 4403) {
              created.onConnectionChange = null;
              teardownSession(created);
              // Invalidate any connectSession still awaiting its handle/ready states.
              connectionAttempt += 1;
              setUnavailable(true);
              setError(null);
              return;
            }
            scheduleReconnect();
          }
        };
        created.onPresenceMessage = (raw) => {
          if (cancelled || adapterRef.current !== created) return;
          const agentTask = parseCollabAgentTaskServerMessage(raw);
          if (agentTask) {
            if (agentTask.phase === "started") {
              setAgentTaskActivity({
                taskId: agentTask.taskId,
                registeredAgentId: agentTask.registeredAgentId,
                agentLabel: agentTask.displayName,
              });
            } else {
              setAgentTaskActivity((current) =>
                current?.taskId === agentTask.taskId ? null : current,
              );
            }
            return;
          }

          const sync = parseCollabPresenceServerMessage(raw);
          if (!sync) return;
          setSelfPeerId(sync.selfPeerId);
          const remotePeers = remoteCollabPeers(sync.peers, sync.selfPeerId, sessionUserId());
          setPeers(remotePeers);
          if (remotePeers.some((peer) => peer.peerKind === "agent")) {
            setAgentTaskActivity(null);
          }
          sendJoinPresence(created);
        };

        const repo = getLayoutCollabRepo();
        repo.networkSubsystem.addNetworkAdapter(created);
        const documentId = resolveLayoutCollabDocumentId(layoutDocumentId);
        const handle = await awaitCollabDocHandle<Spec>(repo, documentId);
        if (!isCurrentAttempt()) return;

        handleRef.current = handle;

        handle.on("change", ({ doc: next }: { doc: Spec }) => {
          if (applyingLocalRef.current) return;
          applyingRemoteRef.current = true;
          try {
            lastSpecRef.current = next;
            onRemoteSpecRef.current(next);
          } finally {
            applyingRemoteRef.current = false;
          }
        });

        await created.whenReady();
        if (!isCurrentAttempt()) return;
        await waitForPostConnectSync(handle);
        if (!isCurrentAttempt()) return;

        const remoteDoc = handle.doc();
        applyingLocalRef.current = true;
        try {
          const pendingLocal = pendingLocalSpecRef.current;
          if (pendingLocal && !specValueEqual(pendingLocal, remoteDoc)) {
            applySpecToHandle(handle, remoteDoc, pendingLocal);
            pendingLocalSpecRef.current = null;
          }
          const current = handle.doc();
          lastSpecRef.current = current;
          const editorSpec = initialSpecRef.current;
          if (editorSpec && !specValueEqual(current, editorSpec)) {
            onRemoteSpecRef.current(current);
          }
        } finally {
          applyingLocalRef.current = false;
        }

        if (!isCurrentAttempt()) return;
        reconnectAttempt = 0;
        setConnected(true);
        setError(null);
        setUnavailable(false);
        sendJoinPresence(created);
      } catch (err) {
        if (isCurrentAttempt()) {
          // Every failure leaves the optional session unattached; a terminal path must not leave
          // its adapter/presence callback live until unmount.
          teardownSession(adapter ?? undefined);
          setConnected(false);
          // A 403 is an authorization decision, not a transient transport failure: retrying mints
          // the same refused ticket forever. Keep local editing working and say collaboration is
          // unavailable rather than looping.
          if (
            (err instanceof ApiFailureError && err.status === 403) ||
            err instanceof CollabDocumentUnavailableError
          ) {
            setUnavailable(true);
            setError(null);
          } else {
            setUnavailable(false);
            setError(err instanceof Error ? err.message : String(err));
            scheduleReconnect();
          }
        }
      }
    };

    void connectSession();

    return () => {
      cancelled = true;
      clearReconnectTimer();
      teardownSession();
      setConnected(false);
      setUnavailable(false);
      setSelfPeerId(null);
      setPeers([]);
      setAgentTaskActivity(null);
    };
  }, [enabled, layoutDocumentId]);

  const updatePresence = useCallback((update: CollabPresenceUpdate) => {
    lastPresenceRef.current = {
      selectedElementId:
        update.selectedElementId !== undefined
          ? update.selectedElementId
          : lastPresenceRef.current.selectedElementId,
      cursorX: update.cursorX !== undefined ? update.cursorX : lastPresenceRef.current.cursorX,
      cursorY: update.cursorY !== undefined ? update.cursorY : lastPresenceRef.current.cursorY,
    };
    adapterRef.current?.sendPresence(
      serializeCollabPresenceClientMessage({
        type: "presence",
        peerKind: "human",
        displayName: collabHumanDisplayName(),
        ...lastPresenceRef.current,
      }),
    );
  }, []);

  const applyLocalSpec = useCallback((next: Spec) => {
    const handle = handleRef.current;
    if (applyingRemoteRef.current || !handle || !handle.isReady()) {
      pendingLocalSpecRef.current = next;
      return;
    }
    pendingLocalSpecRef.current = null;
    applyingLocalRef.current = true;
    try {
      const prev = lastSpecRef.current;
      applySpecToHandle(handle, prev, next);
      lastSpecRef.current = handle.doc();
    } finally {
      applyingLocalRef.current = false;
    }
  }, []);

  return {
    connected,
    error,
    unavailable,
    peers,
    selfPeerId,
    agentTaskActivity,
    applyLocalSpec,
    updatePresence,
  };
}
