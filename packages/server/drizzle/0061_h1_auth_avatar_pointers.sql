-- H1 avatar hardening: the local, authoritative avatar pointer projection.
--
-- The pointer used to be read from ZITADEL user metadata on every `/session` and every avatar image request, so a
-- profile-photo outage took down every admin page and every session paid two IdP round-trips for a fact this database
-- can answer with one indexed row. The table is the read model; ZITADEL metadata is written through best effort for
-- portability only.
--
-- `(org_id, user_id)` is the natural key: one pointer per person per tenant, so a replace upserts in place and a delete
-- cannot leave a second address behind. `object_key` is stored rather than derived so the service can verify the key
-- still names this org/user/version before it reads bytes (a tampered row is a dangling pointer, not a cross-tenant
-- read). `updated_at` is the replace time, not the upload time of every version.
--
-- Additive only: no existing table or column changes. Rollback: drop the table (the ZITADEL metadata write-through still
-- holds the pointer for a read path that is rolled back with the code).
CREATE TABLE "auth_avatar_pointers" (
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"version" text NOT NULL,
	"object_key" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_avatar_pointers_org_id_user_id_pk" PRIMARY KEY("org_id","user_id")
);
