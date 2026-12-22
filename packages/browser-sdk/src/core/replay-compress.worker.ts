import { gzipSync } from "fflate";

type CompressInput = { id: number; json: string };
type CompressOutput = { id: number; compressed: Uint8Array };

self.onmessage = (event: MessageEvent<CompressInput>) => {
  const { id, json } = event.data;
  const compressed = gzipSync(new TextEncoder().encode(json));
  const response: CompressOutput = { id, compressed };
  self.postMessage(response, { transfer: [compressed.buffer] });
};
