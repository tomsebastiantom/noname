import type { CursorPage } from "@noname/contracts";
import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
  pageFromRows,
} from "../../kernel/http/pagination";
import type { ExtensionInstallStore } from "./adapters/postgres-installs";
import { validateExtensionList } from "./extensions";
import type { ExtensionInstall } from "./schema";

/**
 * Install state as an aggregate.
 *
 * The settings document used to be the only record: a whole-document write from more than one place, no revision,
 * no per-install row, so a stale writer could silently revert an enable/disable (EXT-04). Every change here names
 * the extension and the revision it was computed from, and reports the change so the audit trail records who did it.
 */
export interface ExtensionInstallChange {
  orgId: string;
  name: string;
  enabled: boolean;
  revision: number;
  actor: string | null;
}

export interface ExtensionInstallService {
  /** Deployment codec used by the HTTP list parser, lazily resolved from env when not injected. */
  codec(): CursorCodec;
  list(
    orgId: string,
    page: { limit: number; position: ExtensionInstallCursorPosition | null },
  ): Promise<CursorPage<ExtensionInstall>>;
  enabledNames(orgId: string): Promise<string[]>;
  /** Enable/disable one extension. `expectedRevision: null` means "install it now". */
  setEnabled(input: {
    orgId: string;
    name: string;
    enabled: boolean;
    expectedRevision: number | null;
    actor: string | null;
  }): Promise<ExtensionInstall>;
}

/** Stable cursor collection kind for the tenant extension-install list. */
export const EXTENSION_INSTALLS_CURSOR_KIND = "tenant.extension-installs";
const EXTENSION_INSTALLS_SORT = "name:asc";
/** Self-contained keyset position: the unique extension name per tenant. */
export type ExtensionInstallCursorPosition = readonly [name: string];

export function extensionInstallsFingerprint(orgId: string): string {
  return pageCursorFingerprint({ filters: { orgId }, sort: EXTENSION_INSTALLS_SORT });
}

export function assertExtensionInstallCursorPosition(
  raw: readonly unknown[],
): ExtensionInstallCursorPosition {
  if (
    raw.length !== 1 ||
    typeof raw[0] !== "string" ||
    raw[0].length === 0 ||
    raw[0].length > 256
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0]] as const;
}

export class UnknownExtensionError extends Error {
  readonly names: string[];

  constructor(names: string[]) {
    super(`unknown extension(s): ${names.join(", ")}`);
    this.name = "UnknownExtensionError";
    this.names = names;
  }
}

export function createExtensionInstallService(
  store: ExtensionInstallStore,
  options: {
    onChanged?: (change: ExtensionInstallChange) => Promise<void> | void;
    cursorCodec?: CursorCodec;
  } = {},
): ExtensionInstallService {
  let processCodec: CursorCodec | null = options.cursorCodec ?? null;
  const resolveCodec = (): CursorCodec => {
    if (!processCodec) processCodec = cursorCodecFromEnv();
    return processCodec;
  };
  const lazyCodec: CursorCodec = {
    encode: (input) => resolveCodec().encode(input),
    decode: (token, binding) => resolveCodec().decode(token, binding),
  };
  return {
    codec: resolveCodec,
    async list(orgId, page) {
      const rows = await store.list(orgId, page);
      return pageFromRows(
        rows,
        page.limit,
        (row) => [row.name] as const,
        {
          codec: lazyCodec,
          kind: EXTENSION_INSTALLS_CURSOR_KIND,
          fingerprint: extensionInstallsFingerprint(orgId),
        },
      );
    },
    enabledNames: (orgId) => store.enabledNames(orgId),
    async setEnabled(input) {
      const validation = validateExtensionList([input.name]);
      if (!validation.ok) throw new UnknownExtensionError(validation.unknown);

      const install = await store.setEnabled(input);
      // Reported after the write succeeds: an audit row for a change that failed would be a lie.
      await options.onChanged?.({
        orgId: install.orgId,
        name: install.name,
        enabled: install.enabled,
        revision: install.revision,
        actor: input.actor,
      });
      return install;
    },
  };
}
