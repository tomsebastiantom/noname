import type { AnyDocumentId } from "@automerge/automerge-repo/slim";
import { describe, expect, it } from "vitest";
import { awaitCollabDocHandle } from "./await-collab-doc-handle";
import { CollabDocumentUnavailableError } from "./collab-errors";

function repoWithProgress(progress: unknown) {
  return { findWithProgress: () => progress } as never;
}

describe("awaitCollabDocHandle", () => {
  it("rejects an unavailable terminal handle before callers can call doc()", async () => {
    const handle = { isReady: () => false };
    await expect(
      awaitCollabDocHandle(
        repoWithProgress({ state: "unavailable", handle }),
        "doc-1" as AnyDocumentId,
      ),
    ).rejects.toBeInstanceOf(CollabDocumentUnavailableError);
  });

  it("rejects when untilReady settles on an unavailable handle", async () => {
    const handle = { isReady: () => false };
    await expect(
      awaitCollabDocHandle(
        repoWithProgress({ untilReady: async () => handle }),
        "doc-1" as AnyDocumentId,
      ),
    ).rejects.toBeInstanceOf(CollabDocumentUnavailableError);
  });

  it("returns a ready handle", async () => {
    const handle = { isReady: () => true };
    await expect(
      awaitCollabDocHandle(repoWithProgress({ state: "ready", handle }), "doc-1" as AnyDocumentId),
    ).resolves.toBe(handle);
  });
});
