ALTER TABLE "llm_credentials" DROP COLUMN IF EXISTS "trial";
ALTER TABLE "platform_policy" DROP COLUMN IF EXISTS "allowed_models";
ALTER TABLE "platform_policy" DROP COLUMN IF EXISTS "allowed_providers";
