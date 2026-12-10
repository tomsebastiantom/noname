-- H1 round 3: the cross-tenant `deleteByUser(userId)` read filters on `user_id` alone, which the
-- `(org_id, user_id)` primary key cannot serve. A dedicated index keeps a hard user deletion from scanning every
-- tenant's pointers. Additive only; no data change.
--
-- Rollback: DROP INDEX "auth_avatar_pointers_user_id_idx"; the primary key is unaffected.
CREATE INDEX "auth_avatar_pointers_user_id_idx" ON "auth_avatar_pointers" USING btree ("user_id");
