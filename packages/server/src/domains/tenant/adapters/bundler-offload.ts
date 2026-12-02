import { Worker } from "node:worker_threads";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import type { BundleInput, BundleOutput } from "./bundler";

/**
 * Runs one catalog build on a worker thread (EXT-06).
 *
 * The API process serves requests; a rspack build pegs a core and holds the event loop, so builds move off it. The worker is created per build because the tenant worker's
 * own concurrency (`CATALOG_WORKER_CONCURRENCY`) already bounds how many run at once — a pool would add a second limit to reason about.
 */
export async function bundleCatalogOffThread(input: BundleInput): Promise<BundleOutput> {
  // No execArgv: a worker thread inherits the parent's (tsx's loader included), and passing `--import tsx` again registers the loader twice — which kills the thread.
  const worker = new Worker(new URL("./bundler-worker.ts", import.meta.url));

  try {
    return await new Promise<BundleOutput>((resolve, reject) => {
      worker.once("message", (response: { ok: boolean; output?: never; message?: string }) => {
        if (!response.ok) {
          reject(
            new ServiceUnavailableError(response.message ?? "catalog build failed in the worker"),
          );
          return;
        }
        const output = response.output as unknown as {
          remoteEntry: { filename: string; contentB64: string };
          catalog: { filename: string; contentB64: string };
          hash: string;
        };
        resolve({
          remoteEntry: {
            filename: output.remoteEntry.filename,
            content: Buffer.from(output.remoteEntry.contentB64, "base64"),
          },
          catalog: {
            filename: output.catalog.filename,
            content: Buffer.from(output.catalog.contentB64, "base64"),
          },
          hash: output.hash,
        });
      });
      worker.once("error", reject);
      worker.once("exit", (code) => {
        if (code !== 0)
          reject(new ServiceUnavailableError(`catalog build worker exited with code ${code}`));
      });
      worker.postMessage({ input });
    });
  } finally {
    await worker.terminate();
  }
}
