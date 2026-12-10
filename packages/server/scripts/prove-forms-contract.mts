import fs from "node:fs";
import postgres from "postgres";
import { formDefinitionSchema } from "@noname/contracts";

const env = Object.fromEntries(
  fs.readFileSync(".env", "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const databaseUrl = env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is required (the script reads .env)");
  process.exit(2);
}
const sql = postgres(databaseUrl, { max: 1 });
const rows = await sql`select id, key, data from documents where type = 'form' order by updated_at desc limit 20`;
let parsed = 0;
const failures: string[] = [];
for (const row of rows) {
  const definition = { ...row.data, title: row.data.title ?? row.key };
  const result = formDefinitionSchema.safeParse(definition);
  if (result.success) parsed += 1;
  else failures.push(row.id + ": " + result.error.issues.map((i) => i.path.join(".") + " " + i.message).slice(0, 2).join("; "));
}
console.log("forms parsed: " + parsed + "/" + rows.length);
if (failures.length) console.log(failures.slice(0, 3).join("\n"));
await sql.end({ timeout: 5 });
