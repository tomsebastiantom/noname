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
