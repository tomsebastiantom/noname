import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { ServiceUnavailableError } from "../../shared/domain-error";
import type { R2Config } from "../documents/contracts";
import { r2ConfigFromEnv } from "../documents/contracts";
import type { ObjectStorage } from "./ports";

/** The byte-level operations an S3-compatible bucket gives us; the port adds key validation. */
export interface ObjectStorageDriver {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Readable>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

function assertSafeKey(key: string): string {
  if (key.includes("..") || key.startsWith("/") || key.includes("\\")) {
    throw new Error(`invalid storage key: ${key}`);
  }
  return key;
}

/**
 * The `ObjectStorage` port over any S3-compatible driver (§7.1). Kept separate from the R2 client so
 * the key guard is tested without a network: every adapter mounts through this.
 */
export function createS3ObjectStorage(driver: ObjectStorageDriver): ObjectStorage {
  return {
    async put(key, body, contentType) {
      await driver.put(assertSafeKey(key), body, contentType);
    },
    async getStream(key) {
      return driver.get(assertSafeKey(key));
    },
    async delete(key) {
      await driver.delete(assertSafeKey(key));
    },
    async exists(key) {
      return driver.exists(assertSafeKey(key));
    },
  };
}

/**
 * Production storage: a **private** R2 bucket under `reports/{orgId}/{id}.csv`. No `R2_PUBLIC_URL` —
 * an export is reached only through our signed link, never through a public bucket path.
 */
export function createR2ObjectStorage(config: R2Config): ObjectStorage {
  const client = new S3Client({
    region: config.region ?? "auto",
    endpoint: config.endpoint,
    // s3rver (local dev) needs path-style; R2's real endpoint does not.
    forcePathStyle: /localhost|127\.0\.0\.1/.test(config.endpoint),
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
  return createS3ObjectStorage({
    async put(key, body, contentType) {
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      );
    },
    async get(key) {
      const out = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
      if (!out.Body) throw new Error(`missing object: ${key}`);
      return out.Body as Readable;
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
    },
    async exists(key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
        return true;
      } catch {
        return false;
      }
    },
  });
}

export interface ReportsStorageOptions {
  /** Filesystem directory for non-production. */
  dir?: string;
  /** Explicit R2 config (tests); otherwise read from the environment. */
  r2?: R2Config | null;
  /** Force the production decision (tests); otherwise NODE_ENV. */
  production?: boolean;
}

/**
 * Choose the export storage. **Production without R2 is a boot failure, not a filesystem fallback** —
 * a container-local path would silently lose every export when the process moves.
 */
export function createReportsObjectStorage(options: ReportsStorageOptions = {}): ObjectStorage {
  const r2 = options.r2 === undefined ? r2ConfigFromEnv() : options.r2;
  if (r2) return createR2ObjectStorage(r2);

  const production = options.production ?? process.env.NODE_ENV === "production";
  if (production) {
    throw new ServiceUnavailableError(
      "Report exports require R2 in production: set R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY (REPORTS_STORAGE_DIR is a development-only adapter).",
    );
  }
  return createFileSystemObjectStorage(
    options.dir ?? process.env.REPORTS_STORAGE_DIR ?? ".reports",
  );
}

/** Filesystem object storage for local development and tests (never production — see above). */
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
