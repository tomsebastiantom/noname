ALTER TABLE "release_attestations" ADD COLUMN "signature" text;--> statement-breakpoint
ALTER TABLE "release_attestations" ADD COLUMN "signing_key_id" text;--> statement-breakpoint
ALTER TABLE "release_attestations" ADD COLUMN "signing_public_key" text;