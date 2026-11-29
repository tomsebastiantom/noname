import { describe, expect, it } from "vitest";
import {
  collabPeersForRecipient,
  parseCollabAgentTaskServerMessage,
  parseCollabPresenceClientMessage,
  parseCollabPresenceServerMessage,
  serializeCollabPresenceClientMessage,
  serializeCollabPresenceServerMessage,
} from "./collab-presence";

describe("collab presence protocol (debt R3: one owner)", () => {
  it("round-trips a client presence message", () => {
    const raw = serializeCollabPresenceClientMessage({
      type: "presence",
      displayName: "Ada",
      cursorX: 10,
      cursorY: 20,
    });
    expect(parseCollabPresenceClientMessage(raw)).toEqual({
      type: "presence",
      displayName: "Ada",
      cursorX: 10,
      cursorY: 20,
    });
  });

  it("clamps cursors and bounds display names instead of trusting the wire", () => {
    const parsed = parseCollabPresenceClientMessage(
      JSON.stringify({
        type: "presence",
        displayName: "x".repeat(500),
        cursorX: 999_999,
        cursorY: -5,
      }),
    );
    expect(parsed?.displayName).toHaveLength(120);
    expect(parsed?.cursorX).toBe(50_000);
    expect(parsed?.cursorY).toBe(0);
  });

  it("rejects malformed or oversized presence messages", () => {
    expect(parseCollabPresenceClientMessage("not json")).toBeNull();
    expect(parseCollabPresenceClientMessage(JSON.stringify({ type: "other" }))).toBeNull();
    expect(parseCollabPresenceClientMessage("x".repeat(5_000))).toBeNull();
    expect(
      parseCollabPresenceClientMessage(JSON.stringify({ type: "presence", cursorX: "far" })),
    ).toBeNull();
  });

  it("serializes a server presence-sync message", () => {
    const peers = [
      {
        peerId: "p1",
        userId: "u1",
        peerKind: "human" as const,
        displayName: "Ada",
        selectedElementId: "hero",
        cursorX: 120,
        cursorY: 48,
      },
    ];
    const raw = serializeCollabPresenceServerMessage({
      type: "presence-sync",
      selfPeerId: "p1",
      peers,
    });
    expect(JSON.parse(raw)).toEqual({ type: "presence-sync", selfPeerId: "p1", peers });
  });

  it("rejects an oversized presence-sync frame and truncates a long element id", () => {
    expect(parseCollabPresenceServerMessage("x".repeat(40_000))).toBeNull();
    expect(
      parseCollabPresenceClientMessage(
        JSON.stringify({ type: "presence", selectedElementId: "e".repeat(300) }),
      )?.selectedElementId,
    ).toHaveLength(256);
  });

  it("parses a server presence-sync message and defaults unknown peer kinds to human", () => {
    const parsed = parseCollabPresenceServerMessage(
      JSON.stringify({
        type: "presence-sync",
        selfPeerId: "p1",
        peers: [
          { peerId: "p2", userId: "u2", peerKind: "robot" },
          { peerId: "p3", userId: "u3" },
        ],
      }),
    );
    expect(parsed?.peers).toHaveLength(2);
    expect(parsed?.peers[0]).toMatchObject({ peerId: "p2", peerKind: "human" });
    expect(parsed?.peers[1]).toMatchObject({ peerId: "p3", peerKind: "human" });
  });

  it("rejects a presence-sync peer without a user id", () => {
    expect(
      parseCollabPresenceServerMessage(
        JSON.stringify({ type: "presence-sync", selfPeerId: "p1", peers: [{ peerId: "p2" }] }),
      ),
    ).toBeNull();
  });

  it("parses agent-task messages with the shared bounds", () => {
    const parsed = parseCollabAgentTaskServerMessage(
      JSON.stringify({
        type: "agent-task",
        phase: "started",
        taskId: "t1",
        registeredAgentId: "a1",
        displayName: "Agent",
      }),
    );
    expect(parsed?.displayName).toBe("Agent");
    expect(
      parseCollabAgentTaskServerMessage(
        JSON.stringify({
          type: "agent-task",
          phase: "started",
          taskId: "t1",
          registeredAgentId: "a1",
          displayName: "   ",
        }),
      ),
    ).toBeNull();
  });

  it("hides same-account human tabs from a recipient", () => {
    const peers = [
      { peerId: "p1", userId: "u1", peerKind: "human" as const },
      { peerId: "p2", userId: "u1", peerKind: "human" as const },
      { peerId: "p3", userId: "u2", peerKind: "human" as const },
    ].map((peer) => ({
      ...peer,
      displayName: null,
      selectedElementId: null,
      cursorX: null,
      cursorY: null,
    }));

    expect(
      collabPeersForRecipient(peers, { peerId: "p1", userId: "u1", peerKind: "human" }).map(
        (peer) => peer.peerId,
      ),
    ).toEqual(["p1", "p3"]);
  });
});
