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
  list(orgId: string): Promise<ExtensionInstall[]>;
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
  options: { onChanged?: (change: ExtensionInstallChange) => Promise<void> | void } = {},
): ExtensionInstallService {
  return {
    list: (orgId) => store.list(orgId),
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
