import { parentPort } from "node:worker_threads";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { type BundleInput, bundleCatalog } from "./bundler";

/**
 * Worker-thread entry for catalog builds (EXT-06). One job per thread: the tenant worker is rate-limited by `CATALOG_WORKER_CONCURRENCY`, so a pool would be a second
 * limit to reason about for no gain.
 *
 * Buffers do not survive `postMessage` as Buffers, so the payload is base64 on the wire and rebuilt on arrival — the transfer format is the only thing this module
 * adds to `bundleCatalog`.
 */
interface OffloadRequest {
  input: BundleInput;
}

export interface OffloadSuccess {
  ok: true;
  output: {
    remoteEntry: { filename: string; contentB64: string };
    catalog: { filename: string; contentB64: string };
    hash: string;
  };
}

export interface OffloadFailure {
  ok: false;
  message: string;
}

export type OffloadResponse = OffloadSuccess | OffloadFailure;

if (!parentPort) throw new ServiceUnavailableError("bundler-worker must run as a worker thread");
const port = parentPort;

port.on("message", async ({ input }: OffloadRequest) => {
  try {
    const output = await bundleCatalog(input);
    const response: OffloadResponse = {
      ok: true,
      output: {
        remoteEntry: {
          filename: output.remoteEntry.filename,
          contentB64: output.remoteEntry.content.toString("base64"),
        },
        catalog: {
          filename: output.catalog.filename,
          contentB64: output.catalog.content.toString("base64"),
        },
        hash: output.hash,
      },
    };
    port.postMessage(response);
  } catch (error) {
    const response: OffloadResponse = {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
    port.postMessage(response);
  }
});
