import type { AnyDocumentId, DocHandle, Repo } from "@automerge/automerge-repo/slim";
import { CollabDocumentUnavailableError } from "./collab-errors";

const COLLAB_READY_STATES = ["ready", "unavailable"] as const;

/** automerge-repo 2.5: cached terminal handles omit `untilReady` on findWithProgress. */
export async function awaitCollabDocHandle<T>(
  repo: Repo,
  documentId: AnyDocumentId,
): Promise<DocHandle<T>> {
  const progress = repo.findWithProgress<T>(documentId);

  if ("untilReady" in progress && typeof progress.untilReady === "function") {
    const handle = await progress.untilReady([...COLLAB_READY_STATES]);
    if (!handle.isReady()) throw new CollabDocumentUnavailableError();
    return handle;
  }

  if ("subscribe" in progress) {
    return new Promise((resolve, reject) => {
      const unsubscribe = progress.subscribe((state) => {
        if (state.state === "ready") {
          unsubscribe();
          resolve(state.handle);
          return;
        }
        if (state.state === "unavailable") {
          unsubscribe();
          reject(new CollabDocumentUnavailableError());
          return;
        }
        if (state.state === "failed") {
          unsubscribe();
          reject(state.error);
        }
      });
    });
  }

  if (progress.state === "ready") {
    return progress.handle;
  }
  if (progress.state === "unavailable") {
    throw new CollabDocumentUnavailableError();
  }
  if (progress.state === "failed") {
    throw progress.error;
  }

  await progress.handle.whenReady([...COLLAB_READY_STATES]);
  if (!progress.handle.isReady()) throw new CollabDocumentUnavailableError();
  return progress.handle;
}
