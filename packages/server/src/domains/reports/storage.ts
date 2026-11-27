import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { Readable } from "node:stream";
import type { ObjectStorage } from "./ports";

/**
 * Filesystem object storage for local development and tests. The production implementation is the R2
 * adapter behind the same port (§7.1); nothing above this file knows which one is mounted.
 */
export function createFileSystemObjectStorage(baseDir: string): ObjectStorage {
  const resolveKey = (key: string): string => {
    if (key.includes("..") || key.startsWith("/") || key.includes("\\")) {
      throw new Error(`invalid storage key: ${key}`);
    }
    return join(baseDir, normalize(key));
  };

  return {
    async put(key, body) {
      const path = resolveKey(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
    },
    async getStream(key) {
      const path = resolveKey(key);
      await stat(path); // surfaces a missing object as ENOENT before the stream is returned
      return createReadStream(path);
    },
    async delete(key) {
      await rm(resolveKey(key), { force: true });
    },
    async exists(key) {
      try {
        await stat(resolveKey(key));
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** In-memory storage for service tests: no filesystem, no cleanup. */
export function createMemoryObjectStorage(): ObjectStorage & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    async put(key, body) {
      files.set(key, Buffer.from(body));
    },
    async getStream(key) {
      const buffer = files.get(key);
      if (!buffer) throw new Error(`ENOENT: ${key}`);
      return Readable.from(buffer);
    },
    async delete(key) {
      files.delete(key);
    },
    async exists(key) {
      return files.has(key);
    },
  };
}
