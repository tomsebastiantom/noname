import { DSSE_PAYLOAD_TYPE } from "@noname/signing";
import { ValidationError } from "../../kernel/errors/domain-error";
import type { ReleaseAttestationRecord } from "./ports";
import { statementBytes } from "./statement";

/**
 * Export bundle for a release record, in the SLSA-recommended shape: JSON Lines of DSSE envelopes, one per
 * attestation, then (when signed) a key set line, then a metadata line.
 *
 * Three rules that matter more than the format:
 *
 * 1. **The payload is the canonical bytes** — produced by `statementBytes`, the same function the signer used.
 * 2. **The key set is self-asserted.** It is included so a reader can check internal consistency without a
 *    Vault round-trip; it proves nothing about authorship on its own. A trusted pass needs an anchor supplied
 *    out-of-band (RFC-RELEASE-RECORD-VERIFIER §4).
 * 3. **The final line is a hint, not evidence.** It is not covered by any signature or digest, so the verifier
 *    must derive chain head, sequence and counts from the envelopes.
 */

export const RECORD_BUNDLE = "noname.release-record/v1";

export type BundleEnvelope = {
  payloadType: string;
  payload: string;
  signatures: Array<{ keyid: string; sig: string }>;
};

/** One envelope. Signatures are empty when signing is not configured — the verifier says UNSIGNED, not PASS. */
export function envelopeFor(record: ReleaseAttestationRecord): BundleEnvelope {
  return {
    payloadType: DSSE_PAYLOAD_TYPE,
    payload: Buffer.from(statementBytes(record.payload)).toString("base64"),
    signatures:
      record.signature && record.signingKeyId
        ? [{ keyid: record.signingKeyId, sig: record.signature }]
        : [],
  };
}

function keySetLine(records: readonly ReleaseAttestationRecord[]): string | null {
  const keys = new Map<string, { keyId: string; publicKey: string }>();
  for (const record of records) {
    if (!record.signingKeyId || !record.signingPublicKey) continue;
    if (!keys.has(record.signingKeyId)) {
      keys.set(record.signingKeyId, {
        keyId: record.signingKeyId,
        publicKey: record.signingPublicKey,
      });
    }
  }
  if (keys.size === 0) return null;

  return JSON.stringify({
    keySet: [...keys.values()],
    note: "self-asserted public keys — a trusted pass requires an out-of-band anchor",
  });
}

export function renderRecordBundle(
  records: readonly ReleaseAttestationRecord[],
  options: { orgId: string },
): string {
  const ordered = [...records].sort((a, b) => a.sequence - b.sequence);
  const first = ordered[0];
  const head = ordered[ordered.length - 1];
  if (!first || !head) {
    throw new ValidationError("records", "cannot render an empty release record");
  }

  const lines = ordered.map((record) => JSON.stringify(envelopeFor(record)));

  const keySet = keySetLine(ordered);
  if (keySet) lines.push(keySet);

  lines.push(
    JSON.stringify({
      bundle: RECORD_BUNDLE,
      note: "metadata only — not covered by any digest; derive these values from the envelopes",
      orgId: options.orgId,
      releaseId: head.releaseId,
      attestations: ordered.length,
      firstSequence: first.sequence,
      lastSequence: head.sequence,
      head: head.payloadDigest,
      signed: ordered.every((record) => record.signature !== null),
    }),
  );

  return `${lines.join("\n")}\n`;
}
