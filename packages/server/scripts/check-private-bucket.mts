/**
 * Prove the private bucket refuses anonymous reads (EXT-02's last remainder).
 *
 * The dev stack cannot verify this: s3rver neither validates the signature value nor enforces a bucket policy, so "a private object is unreachable unsigned" is
 * only true where the real policy is applied. That made the last item of EXT-02 unverifiable-in-principle from the test suite — which is exactly the kind of gap
 * that rots into "we think so".
 *
 * So it becomes a command anyone can run against an environment, with its own exit code:
 *
 *   R2_ENDPOINT=https://… R2_BUCKET=noname-assets node --experimental-strip-types packages/server/scripts/check-private-bucket.mts
 *
 * What it checks, in order, because each answer means something different:
 *   1. an unsigned GET of a **known** key must be 403 (the policy denies anonymous reads);
 *   2. an unsigned GET of a **nonexistent** key must ALSO be 403, not 404 — a 404 would mean the request was authorised and the bucket merely lacks the object,
 *      which is the failure mode a listing-only check hides;
 *   3. the public bucket, if configured, is allowed to answer 200 — that is its job.
 *
 * It never touches credentials: no signature is minted, which is the point. Exit 1 on any failure, so CI or a deploy step can gate on it.
 */

interface CheckResult {
  check: string;
  ok: boolean;
  detail: string;
}

const endpoint = process.env.R2_ENDPOINT?.replace(/\/$/, "");
const privateBucket = process.env.R2_BUCKET?.trim();
const publicBucket = process.env.R2_PUBLIC_BUCKET?.trim() || `${privateBucket}-public`;
const knownKey = process.env.EXT02_PROBE_KEY?.trim() || "assets/v1/probe-does-not-exist/original";

if (!endpoint || !privateBucket) {
  console.error("R2_ENDPOINT and R2_BUCKET are required — this checks a real deployment, not the dev stack.");
  process.exit(2);
}

const results: CheckResult[] = [];

/** An unsigned request: no signer, no credentials, exactly what an attacker with a leaked URL would send. */
async function unsignedStatus(url: string): Promise<number> {
  const response = await fetch(url, { method: "GET" });
  // Drain the body so the connection is reusable and the status is the only thing we act on.
  await response.arrayBuffer();
  return response.status;
}

async function checkPrivate(key: string, label: string): Promise<void> {
  const status = await unsignedStatus(`${endpoint}/${privateBucket}/${key}`);
  // 403 is the only acceptable answer for a private bucket: the policy denied it.
  const ok = status === 403;
  results.push({
    check: `${label} (${key}) is denied anonymously`,
    ok,
    detail:
      status === 403
        ? "403 — the bucket policy denies anonymous reads"
        : status === 404
          ? `404 — the request was AUTHORISED and the object simply is not there; the private bucket is readable`
          : `${status} — expected 403`,
  });
}

await checkPrivate(knownKey, "an unsigned read of a private key");
await checkPrivate(`assets/v1/${Date.now()}-nonexistent/original`, "an unsigned read of a missing private key");

const publicStatus = await unsignedStatus(`${endpoint}/${publicBucket}/`);
results.push({
  check: `the public mirror (${publicBucket}) still answers`,
  // A public bucket may deny listing while allowing object reads; 200 and 403 are both healthy here, 404 means it does not exist.
  ok: publicStatus === 200 || publicStatus === 403,
  detail: publicStatus === 404 ? "404 — the public bucket is missing" : `${publicStatus} — reachable`,
});

for (const result of results) {
  console.log(`${result.ok ? "PASS" : "FAIL"} ${result.check} — ${result.detail}`);
}

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
// `process.exit(1)` here killed the process mid-request on Windows (libuv: "Assertion failed … UV_HANDLE_CLOSING") and reported
// 0xC0000409 instead of 1, which no deploy script can branch on. Setting the code and letting the loop drain exits cleanly.
if (failed.length > 0) process.exitCode = 1;
