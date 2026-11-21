import {
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
  generateKeyPairSync,
  randomUUID,
} from "node:crypto";

/**
 * Per-org Ed25519 signing for release attestations.
 *
 * Why per-org rather than one platform key: a departing client can be handed their own public key and the
 * private key destroyed, which is a stronger statement than "we signed it with the key that also signs
 * everyone else". The operational cost is one Vault entry and one provisioning step per tenant.
 *
 * What a signature proves, and what it does not: it proves *these exact bytes* were signed by the holder of
 * this key. It does not prove the artifacts are safe or reproducible, and a bundle that carries its own
 * public key proves internal consistency only — a verifier needs a trust anchor from outside (see
 * docs/2026-11-20/RFC-RELEASE-RECORD-VERIFIER.md §4).
 */

export const DSSE_PAYLOAD_TYPE = "application/vnd.in-toto+json";
export const SIGNING_ALGORITHM = "ed25519";

export type OrgSigningKey = {
  keyId: string;
  /** PKCS#8 DER, base64. Never leaves Vault in production. */
  privateKeyPkcs8: string;
  /** SPKI DER, base64. Public by definition. */
  publicKeySpki: string;
  validFrom: string;
  algorithm: typeof SIGNING_ALGORITHM;
};

export type AttestationSignature = {
  keyId: string;
  /** Base64 Ed25519 signature over the DSSE PAE of the payload. */
  signature: string;
  publicKey: string;
};

export interface AttestationSigner {
  /**
   * Signs one attestation payload for an org.
   *
   * Returns `null` only when signing is genuinely not configured for this org *and* the deployment does not
   * require it. A deployment that requires signing must throw instead — an unsigned record produced under a
   * "signing enabled" configuration is worse than a failed release.
   */
  sign(input: { orgId: string; payload: Uint8Array }): Promise<AttestationSignature | null>;
}

/**
 * DSSE pre-authentication encoding:
 *   "DSSEv1 " + len(type) + " " + type + " " + len(payload) + " " + payload
 * Lengths are byte lengths in ASCII decimal. Signing this instead of the raw payload prevents
 * type-confusion attacks where a payload is reinterpreted under another media type.
 */
export function dssePae(payloadType: string, payload: Uint8Array): Buffer {
  const type = Buffer.from(payloadType, "utf8");
  return Buffer.concat([
    Buffer.from("DSSEv1 ", "utf8"),
    Buffer.from(String(type.length), "ascii"),
    Buffer.from(" ", "ascii"),
    type,
    Buffer.from(" ", "ascii"),
    Buffer.from(String(payload.length), "ascii"),
    Buffer.from(" ", "ascii"),
    Buffer.from(payload),
  ]);
}

/** Generates a fresh per-org key. Call once at provisioning; store the result in Vault. */
export function createOrgSigningKey(now: Date = new Date()): OrgSigningKey {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    keyId: `ed25519:${randomUUID()}`,
    privateKeyPkcs8: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    publicKeySpki: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    validFrom: now.toISOString(),
    algorithm: SIGNING_ALGORITHM,
  };
}

export function signPayload(
  key: Pick<OrgSigningKey, "keyId" | "privateKeyPkcs8" | "publicKeySpki">,
  payload: Uint8Array,
): AttestationSignature {
  const privateKey = createPrivateKey({
    key: Buffer.from(key.privateKeyPkcs8, "base64"),
    format: "der",
    type: "pkcs8",
  });

  return {
    keyId: key.keyId,
    signature: cryptoSign(null, dssePae(DSSE_PAYLOAD_TYPE, payload), privateKey).toString("base64"),
    publicKey: key.publicKeySpki,
  };
}

/** Verification half — shared with tests now and with `@noname/verify` later. */
export function verifyPayloadSignature(input: {
  payload: Uint8Array;
  signature: string;
  publicKeySpki: string;
}): boolean {
  try {
    const publicKey = createPublicKey({
      key: Buffer.from(input.publicKeySpki, "base64"),
      format: "der",
      type: "spki",
    });
    return cryptoVerify(
      null,
      dssePae(DSSE_PAYLOAD_TYPE, input.payload),
      publicKey,
      Buffer.from(input.signature, "base64"),
    );
  } catch {
    return false;
  }
}

/** A signer backed by one in-memory key. Used by tests and by single-tenant local runs. */
export function createStaticSigner(key: OrgSigningKey): AttestationSigner {
  return {
    async sign({ payload }) {
      return signPayload(key, payload);
    },
  };
}

export type VaultSigningConfig = {
  addr: string;
  token: string;
  mount: string;
  pathPrefix: string;
};

function signingPath(config: VaultSigningConfig, orgId: string): string {
  return `${config.pathPrefix}/orgs/${orgId}/attestation/signing`;
}

/**
 * Vault-backed signer: one key per org at `<prefix>/orgs/<org>/attestation/signing`.
 *
 * Keys are cached in memory because a release signs two records, and Vault is not a per-request dependency.
 * A missing key throws rather than degrading to unsigned: if this signer was configured, an unsigned record
 * would be a silent lie about the deployment's guarantees.
 */
export function createVaultSigner(
  config: VaultSigningConfig,
  options: { fetchImpl?: typeof fetch } = {},
): AttestationSigner {
  const doFetch = options.fetchImpl ?? fetch;
  const cache = new Map<string, OrgSigningKey>();

  async function loadKey(orgId: string): Promise<OrgSigningKey> {
    const cached = cache.get(orgId);
    if (cached) return cached;

    const base = config.addr.replace(/\/$/, "");
    const url = `${base}/v1/${config.mount}/data/${signingPath(config, orgId)}`;
    const response = await doFetch(url, { headers: { "X-Vault-Token": config.token } });
    if (!response.ok) {
      throw new Error(
        `no attesting key for org ${orgId} in Vault (${response.status}); provision one before releasing`,
      );
    }

    const body = (await response.json()) as {
      data?: { data?: Partial<OrgSigningKey> };
    };
    const data = body.data?.data;
    if (!data?.keyId || !data.privateKeyPkcs8 || !data.publicKeySpki) {
      throw new Error(`attesting key for org ${orgId} is malformed in Vault`);
    }

    const key: OrgSigningKey = {
      keyId: data.keyId,
      privateKeyPkcs8: data.privateKeyPkcs8,
      publicKeySpki: data.publicKeySpki,
      validFrom: data.validFrom ?? new Date(0).toISOString(),
      algorithm: SIGNING_ALGORITHM,
    };
    cache.set(orgId, key);
    return key;
  }

  return {
    async sign({ orgId, payload }) {
      return signPayload(await loadKey(orgId), payload);
    },
  };
}

export function vaultSigningConfigFromEnv(): VaultSigningConfig | null {
  const addr = process.env.VAULT_ADDR;
  const token = process.env.VAULT_TOKEN;
  if (!addr || !token) return null;
  return {
    addr,
    token,
    mount: process.env.VAULT_MOUNT ?? "secret",
    pathPrefix: process.env.VAULT_PATH_PREFIX ?? "noname",
  };
}
