CREATE TYPE "public"."release_attestation_kind" AS ENUM('build', 'approval');--> statement-breakpoint
CREATE TABLE "release_attestations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"release_id" uuid NOT NULL,
	"kind" "release_attestation_kind" NOT NULL,
	"sequence" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"payload_digest" text NOT NULL,
	"previous_digest" text,
	"subject_of_digest" text,
	"verdict_status" text,
	"verdict_run_id" text,
	"checks_version" text,
	"actor_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "release_attestations_org_sequence_uq" ON "release_attestations" USING btree ("org_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "release_attestations_one_build_uq" ON "release_attestations" USING btree ("org_id","release_id") WHERE "release_attestations"."kind" = 'build';--> statement-breakpoint
CREATE INDEX "release_attestations_org_release_idx" ON "release_attestations" USING btree ("org_id","release_id");--> statement-breakpoint
CREATE INDEX "release_attestations_org_created_idx" ON "release_attestations" USING btree ("org_id","created_at");