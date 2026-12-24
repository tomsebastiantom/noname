import { isLlmError, type LlmError, llmError } from "./errors";
import type { LlmVaultPort } from "./ports";
import { assertProviderBaseUrlAllowed } from "./provider-url";
import type {
  ModelCredentialResolution,
  ModelCredentialResolver,
  ModelCredentialResolverInput,
  ResolvedModelCredential,
} from "./runtime/types";
import type { LlmRunSelection, LlmSelectionService } from "./selection";

/**
 * The gateway's credential-resolver port, implemented over `llm` selection + the Vault port.
 *
 * Selection re-runs on every model call, so a revoked/disabled/expired credential or a changed
 * policy fails closed at call time, not only when the run was created. Ordered candidates are read
 * from Vault in order: a missing secret on one candidate is skipped when another configured
 * candidate exists (and no explicit credential was chosen); Vault unconfigured/unavailable is always
 * a typed failure — never an env key and never a mock.
 */
export function createLlmCredentialResolver(deps: {
  selection: Pick<LlmSelectionService, "resolveRunSelection">;
  vault: LlmVaultPort;
}): ModelCredentialResolver {
  return {
    async resolve(request: ModelCredentialResolverInput): Promise<ModelCredentialResolution> {
      let resolvedSelection: LlmRunSelection;
      try {
        resolvedSelection = await deps.selection.resolveRunSelection({
          orgId: request.orgId,
          model: request.model,
          ...(request.userId ? { userId: request.userId } : {}),
          ...(request.agentType ? { agentType: request.agentType } : {}),
          ...(request.channel ? { channel: request.channel } : {}),
          ...(request.credentialId ? { credentialId: request.credentialId } : {}),
          ...(request.funding ? { funding: request.funding } : {}),
        });
      } catch (cause) {
        if (isLlmError(cause)) return { ok: false, error: cause };
        throw cause;
      }
      const explicit = resolvedSelection.explicitCredentialId !== null;
      const credentials: ResolvedModelCredential[] = [];
      let firstMissing: LlmError | null = null;
      for (const candidate of resolvedSelection.credentials) {
        try {
          // Fail closed on a legacy/out-of-band provider row that bypasses the create/update SSRF
          // rules: a tenant (org-scoped) provider base URL must still be a public https endpoint at
          // model-call resolution time (review round 2 P0-A). Platform-scoped self-hosted rows stay
          // allowed; embedded credentials are rejected in every scope.
          assertProviderBaseUrlAllowed(
            candidate.provider.kind,
            candidate.provider.baseUrl,
            candidate.provider.scope,
          );
          const secret = await deps.vault.get(candidate.credential.vaultPath);
          if (!secret || secret.apiKey.trim().length === 0) {
            const missing = llmError(
              "LLM_CREDENTIAL_SECRET_MISSING",
              "The LLM credential has no stored secret",
              { credentialId: candidate.credential.id },
            );
            if (explicit || resolvedSelection.credentials.length === 1) {
              return { ok: false, error: missing };
            }
            firstMissing ??= missing;
            continue;
          }
          credentials.push({
            credentialId: candidate.credential.id,
            providerId: candidate.provider.id,
            providerKind: candidate.provider.kind,
            providerScope: candidate.provider.scope,
            baseUrl: candidate.provider.baseUrl,
            funding: candidate.credential.funding,
            apiKey: secret.apiKey,
          });
        } catch (cause) {
          if (!isLlmError(cause)) throw cause;
          // Vault is unconfigured/unreachable: fail closed immediately, never try an env key.
          if (
            cause.llmCode === "LLM_VAULT_UNCONFIGURED" ||
            cause.llmCode === "LLM_VAULT_UNAVAILABLE"
          ) {
            return { ok: false, error: cause };
          }
          if (cause.llmCode === "LLM_CREDENTIAL_SECRET_MISSING") {
            if (explicit || resolvedSelection.credentials.length === 1) {
              return { ok: false, error: cause };
            }
            firstMissing ??= cause;
            continue;
          }
          return { ok: false, error: cause };
        }
      }
      if (credentials.length === 0) {
        return {
          ok: false,
          error:
            firstMissing ??
            llmError(
              "LLM_CREDENTIAL_SECRET_MISSING",
              "No LLM credential candidate has a stored secret",
              {
                model: request.model,
              },
            ),
        };
      }
      return { ok: true, credentials };
    },
  };
}
