# Platform LLM provider setup — one guided, atomic flow

**Status:** accepted design, implementation in L116/L117
**Owner decision (2026-12-26):** pre-prod, no legacy/dual UI paths. Replace the separate platform provider, API-key
and manual-model creation forms with one guided **Add platform provider** flow modeled on LiteLLM's Add Model. Keep
provider, credential and model as separate resources underneath so multiple keys, rotation and independent model
availability remain possible.

## UX

**Add platform provider** (one entry point) has four steps:

1. **Provider** — name, kind, OpenAI-compatible base URL. Unsaved at this step.
2. **Key** — label, API key, trial/expiry. **Test & fetch models** calls the provider with the draft key; no
   credential is persisted.
3. **Models** — the fetched model list with multi-select (search/select-all), default model restricted to this
   provider, optional allowlist. Selected models are imported as fetched rows. Manual model add remains a fallback for
   providers without a listing endpoint, not a second provider-setup path.
4. **Defaults & limits** — default model, allowlist, token/rate/concurrency limits, trial/expiry. **Save** creates the
   provider, credential and selected models in one commit; nothing exists if the user cancels before save.

Existing providers get **Add key** (same flow, provider step skipped; key test uses the stored provider config) and
**Add model** (manual fallback). Rotate/edit/retire remain resource actions. Organization/member policy pickers remain
cross-provider.

## Backend (new use-case command, not a UI-only sequence)

- `POST /api/platform/llm/provider-setups:preview` — body either
  `{ provider: ProviderCreateInput, apiKey }` or `{ providerId, apiKey }`. Verifies the draft key and returns its model
  listing; never stores the key or provider. Platform-operator guard only; base URL validation/SSRF posture is the same
  as provider create/test. The preview is audited (`platform.llm.provider_setup.previewed`) for parity with the tenant
  draft-key preview: the draft key left the server. Its metadata carries the existing `providerId` or the draft
  provider name/kind, plus model count, `credentialVerified` and `verificationMethod` — never the key or base URL.
- `POST /api/platform/llm/provider-setups` — body provider create input + credential create fields (label, apiKey,
  trial, expiresAt, limits, default/allowlist model ids using the new provider) + selected fetched models. The server
  performs client verification, stores the API key in Vault, and commits provider + credential + fetched models in one
  storage transaction. On transaction failure the Vault secret is retired; on Vault failure nothing is committed. One
  typed error for name/conflict/validation; no partial provider without a key.
- Model IDs in default/allowlist must belong to the setup's selected/imported models and pass the existing policy
  validation. Model source is `fetched`; manual models remain the separate resource action.
- Use-case logic lives in the LLM service; storage gains one transaction-scoped `insertProviderSetup` port (Postgres
  transaction, fake-storage implementation); route only parses/guards/audits. Audit one
  `platform.llm.provider_setup.created` event carrying provider/credential ids, model ids/count, verification outcome;
  do not emit a partial event before commit. (The preview's own audit row is the separate
  `platform.llm.provider_setup.previewed` event above, written after the preview succeeds.)
- Existing create credential/provider routes remain for resource actions (Add key to an existing provider, API
  clients); the guided wizard uses the new setup command for new providers. No legacy UI forms are kept.

## Why this shape

- LiteLLM Add Model combines provider, model selection and key test; OpenRouter/Portkey keep credentials, models and
  budgets as separate resources under the hood. This gives the combined setup UX without losing multiple-key/rotation
  or model availability.
- Draft preview + atomic final commit removes the "provider with no key/model" abandoned state and avoids a UI-only
  sequence that can leave partial resources.
- The provider preview is a real domain read (endpoint adapter + verification profile); it does not duplicate the
  credential test path.

## Usage/pricing (separate decision, not part of this change)

Current ledger stores tokens only; provider-reported cache/reasoning/cost are normalized in runtime but dropped, and
missing usage maps to 0. Pricing requires a versioned model price (input/output/cache/reasoning, provider cost vs
billable cost), accurate usage provenance (`provider`/`estimated`/`unknown`), provider reconciliation, and cost
budgets/credits. Do not attach prices to the setup flow until that ledger exists.

## L119 backend extension (2026-12-26)

**Status:** implemented in L119 (base `7ad2ba89`, branch `lane/L119-provider-setup-backend-2`).

- **Manual setup models.** Selected model items in both guided setup commands now accept an optional
  `source: "fetched" | "manual"` defaulting to `"fetched"` (`llmPlatformSetupModelInputSchema`). Manual rows
  are stored `source: "manual", available: true, lastSeenAt: null`; fetched rows get `lastSeenAt: at`. A new
  provider whose preview returns zero models is still savable through manual model rows; defaults/allowlists
  remain constrained to the selected/available models.
- **Existing-provider credential setup.** Add key to an existing provider uses the new use-case command
  `POST /api/platform/llm/credential-setups` (platform route table `createCredentialSetup`), body
  `{ providerId, credential, models }` with the same credential fields and `{ modelId }` default/allowlist refs
  expanded to `providerId`, response `{ credential, models }`. The service `createPlatformCredentialSetup`
  validates the platform provider and the existing available catalogue plus the selected rows, verifies the
  draft key, writes Vault, and commits the credential + selected model rows in one transaction through the new
  `LlmStoragePort.insertCredentialSetup` port (Postgres `db.transaction` + memory fake). A failed transaction
  retires the Vault secret; `onVerification` fires only after commit. No provider row is created. The existing
  `POST /api/platform/llm/credentials` resource route remains for API/client use.
- **Merge rules.** Fetched selections refresh only existing fetched rows (display name/lastSeen/metadata/
  updatedAt; availability and source are never changed, so an admin-disabled fetched row stays disabled) and
  never touch manual rows. Manual selections are insert-only: new rows are available with `lastSeenAt: null`;
  an existing row is never flipped, re-enabled or renamed. One pure
  `mergeSetupModelRows(existing, selected, at, { providerId, newId })` helper is shared by the service's policy
  validation catalogue and the memory fake; the Postgres SQL mirrors it and the real-DB integration suite
  cross-checks the two (including a disabled fetched row selected as fetched being rejected as default and
  allowlist, and manual/fetched source/availability/`lastSeenAt` read-back).
- **Audit.** Existing-provider setup emits exactly one `platform.llm.credential_setup.created` event after
  commit, subjectType `llm.credential_setup` with the credential id as subject, metadata `providerId`,
  `credentialId`, `modelIds`, `modelCount` and the verification outcome (never the key). Provider setup keeps
  `platform.llm.provider_setup.created`; both previews keep their `provider_setup.previewed` event.

## L120 verification skip (2026-12-27)

**Status:** implemented in L120 (base `0e4a741a`, branch `lane/L120-setup-skip-verification`).

- **Explicit mode on both guided setup inputs.** `POST /api/platform/llm/provider-setups` and
  `POST /api/platform/llm/credential-setups` accept an optional top-level
  `verification: "required" | "skip"` (`llmSetupVerificationModeSchema`), defaulting to `"required"`.
  Strict bodies reject any other value with a 400. The preview input and its read-only behavior are
  unchanged; a failed preview is what the UI offers the explicit skip/manual path for.
- **`required` is unchanged.** The draft key is verified through the provider endpoint before Vault and
  storage; `onVerification` fires after commit and the setup audit records the endpoint outcome
  (`credentialVerified`/`verificationMethod`). Omitting the field keeps this path.
- **`skip` never calls the provider endpoint.** It still runs the full non-network validation: provider
  base URL/SSRF posture and `capabilities.verification` profile, provider name conflict, credential
  label/key bounds and future expiry, selected-model bounds/source/uniqueness, and default/allowlist
  policy against the selected models (new provider) or the post-merge existing catalogue (Add key).
  The key is written to Vault before the same atomic storage transaction; a transaction failure still
  retires the Vault secret. The key is therefore saved even when an endpoint would have rejected it —
  only on this explicit request. `onVerification` is not called.
- **Audit truth.** A skipped setup still emits exactly one created event after commit, with
  `credentialVerified:false` and `verificationMethod:"none"` (provider setup:
  `platform.llm.provider_setup.created`; Add key: `platform.llm.credential_setup.created`). Both created
  events also carry `verificationMode:"required"|"skip"` from the explicit request, so an operator's
  skip choice is distinguishable from a required save whose provider profile is `none` (which also
  truthfully reports `credentialVerified:false`). Skipping is never silent: the request must carry
  `verification:"skip"` and the audit row records the mode and unverified outcome alongside
  provider/credential/model ids. The preview audit is unchanged.
- **UI contract (L117).** Offer skip/manual only after an explicit user choice on a preview failure;
  send `verification:"skip"` on the save command for that choice and keep the default `required` path
  otherwise. No new response shape: the response still contains only the committed provider/credential/
  model DTOs; the audit row is the durable record of the unverified setup. A later credential test or
  model refresh re-verifies the stored key against the provider.
