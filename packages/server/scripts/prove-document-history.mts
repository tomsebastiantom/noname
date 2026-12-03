#!/usr/bin/env tsx
/**
 * Prove the publish history against the real database (SRV-CX-03).
 *
 * Publishing used to only flip a status, so editing the row changed what visitors saw and the previous content was gone. This creates a throwaway layout, publishes
 * it, edits it, publishes again, and then asks the two questions the finding names: what has been live, and what was live at a given instant.
 *
 * Rollback: the script deletes the rows it created (documents + document_versions for its unique key).
 */
import "dotenv/config";
import { and, eq } from "drizzle-orm";
import { createDatabase } from "../src/drizzle";
import { createPostgresDocumentStorage } from "../src/domains/documents/adapters/postgres";
import { documentVersions, documents } from "../src/domains/documents/schema";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}

const db = createDatabase(url);
const storage = createPostgresDocumentStorage(db);
const orgId = process.env.SEED_ORG_ID ?? "398655937176469540";
const key = `history-proof-${Date.now()}`;

const created = await storage.createDocument({
  orgId,
  type: "layout",
  key,
  segment: "default",
  status: "draft",
  data: { templateName: key, segment: "default", spec: { root: "a", elements: {}, version: 1 } },
});
await storage.publishDocument(orgId, created.id);
const firstPublish = new Date();

await new Promise((resolve) => setTimeout(resolve, 20));
// Edit the live row, as the editor does, then publish again.
await storage.updateDocument(orgId, created.id, {
  templateName: key,
  segment: "default",
  spec: { root: "a", elements: {}, version: 2 },
});
await storage.publishDocument(orgId, created.id);

const versions = await storage.listVersions(orgId, created.id);
const atFirst = await storage.versionAt(orgId, created.id, new Date(firstPublish.getTime() + 10));
console.log(`versions recorded: ${versions.length}`);
console.log(`spec versions, newest first: ${versions.map((v) => (v.data.spec as { version?: number }).version).join(", ")}`);
console.log(`live at the moment of the first publish: spec version ${(atFirst?.data.spec as { version?: number }).version}`);

const ok = versions.length === 2 && (atFirst?.data.spec as { version?: number }).version === 1;
console.log(ok ? "history answers both questions" : "history did not record what was live");

// Rollback: remove everything this proof created.
await db.delete(documentVersions).where(and(eq(documentVersions.orgId, orgId), eq(documentVersions.key, key)));
await db.delete(documents).where(and(eq(documents.orgId, orgId), eq(documents.key, key)));
await db.$client.end({ timeout: 5 });
if (!ok) process.exitCode = 1;
