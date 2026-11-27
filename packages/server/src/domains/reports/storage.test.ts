import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  createReportsObjectStorage,
  createS3ObjectStorage,
  type ObjectStorageDriver,
} from "./storage";

function fakeDriver(): ObjectStorageDriver & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    async put(key, body) {
      files.set(key, Buffer.from(body));
    },
    async get(key) {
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

async function readAll(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

describe("reports object storage (RFC-REPORTS-001 §7.1)", () => {
  it("mounts the port over any S3-compatible driver", async () => {
    const driver = fakeDriver();
    const storage = createS3ObjectStorage(driver);

    await storage.put("reports/org-1/export-1.csv", Buffer.from("a,b"), "text/csv");
    expect(driver.files.get("reports/org-1/export-1.csv")?.toString()).toBe("a,b");
    expect(await readAll(await storage.getStream("reports/org-1/export-1.csv"))).toBe("a,b");
    expect(await storage.exists("reports/org-1/export-1.csv")).toBe(true);

    await storage.delete("reports/org-1/export-1.csv");
    expect(await storage.exists("reports/org-1/export-1.csv")).toBe(false);
  });

  it("refuses a key that could escape the prefix", async () => {
    const storage = createS3ObjectStorage(fakeDriver());
    await expect(storage.put("../etc/passwd", Buffer.from("x"), "text/csv")).rejects.toThrow(
      /invalid storage key/,
    );
    await expect(storage.exists("/abs/path")).rejects.toThrow(/invalid storage key/);
  });

  it("fails at boot in production without R2 instead of using a filesystem", () => {
    expect(() => createReportsObjectStorage({ r2: null, production: true })).toThrow(
      /require R2 in production/,
    );
  });

  it("uses the filesystem for a non-production environment", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reports-storage-"));
    const storage = createReportsObjectStorage({ r2: null, production: false, dir });
    await storage.put("reports/org-1/export-2.csv", Buffer.from("x"), "text/csv");
    expect(await storage.exists("reports/org-1/export-2.csv")).toBe(true);
  });
});
