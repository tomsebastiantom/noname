/**
 * DSSE (Dead Simple Signing Envelope) pre-authentication encoding — the other half of "what bytes are signed".
 *
 *   "DSSEv1 " + len(type) + " " + type + " " + len(payload) + " " + payload
 *
 * Lengths are byte lengths in ASCII decimal. Signing this instead of the raw payload prevents type-confusion
 * attacks where a payload is reinterpreted under another media type.
 */
export const DSSE_PAYLOAD_TYPE = "application/vnd.in-toto+json";

export function dssePae(payloadType: string, payload: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(payloadType);
  const prefix = new TextEncoder().encode(
    `DSSEv1 ${typeBytes.length} ${payloadType} ${payload.length} `,
  );
  const encoded = new Uint8Array(prefix.length + payload.length);
  encoded.set(prefix, 0);
  encoded.set(payload, prefix.length);
  return encoded;
}
