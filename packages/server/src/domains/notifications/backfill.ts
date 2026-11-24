/**
 * Backfill (RFC-COMMS-001 §8). Three idempotent passes, in this order:
 *
 *   A. contacts   — everyone already messaged gets a contact row, so the gate and the People page
 *                   can see them at all.
 *   B. suppressions — historical hard bounces and complaints become suppression rows. Without this
 *                   the gate would re-send to addresses that already bounced, which is the exact
 *                   harm it exists to prevent.
 *   C. consent    — the old boolean `marketing` preference becomes a ledger row. The decision taken
 *                   here: an existing `true` is a grant recorded as `pre-migration`, because they did
 *                   opt in and we simply did not keep the text. `false` is a withdrawal.
 *
 * Every statement is `on conflict do nothing`, so re-running after a partial failure is safe, and a
 * second run reports zero new rows.
 */
import { sql } from "drizzle-orm";
import type { Database } from "../../drizzle";

export interface BackfillResult {
  contacts: number;
  suppressions: number;
  consents: number;
}

/** Email lowercased; phone reduced to digits (E.164-lite, matching `normalizePhone`). */
function addressSql(column: unknown, channelColumn: unknown) {
  return sql`case when ${channelColumn} = 'email'
    then lower(trim(${column}))
    else regexp_replace(${column}, '[^0-9]', '', 'g') end`;
}

export async function backfillCommsContacts(db: Database, orgId: string): Promise<BackfillResult> {
  return db.transaction(async (tx) => {
    // A1 — known people (has a user id): one row per (org, user), both addresses at once.
    const contactsByUser = await tx.execute(sql`
      insert into comms_contacts (id, org_id, user_id, email, phone, source)
      select gen_random_uuid(), org_id, user_id,
             min(address) filter (where channel = 'email'),
             min(address) filter (where channel = 'sms'),
             'backfill'
      from (
        select distinct org_id, user_id, channel, ${addressSql(sql`to_address`, sql`channel`)} as address
        from comms_deliveries
        where org_id = ${orgId} and user_id is not null and channel in ('email', 'sms')
      ) t
      group by org_id, user_id
      on conflict do nothing
      returning id
    `);

    // A2 — anonymous recipients (form-only contacts): keyed by address.
    const anonymousEmail = await tx.execute(sql`
      insert into comms_contacts (id, org_id, user_id, email, source)
      select gen_random_uuid(), org_id, null, address, 'backfill'
      from (
        select distinct org_id, lower(trim(to_address)) as address
        from comms_deliveries
        where org_id = ${orgId} and user_id is null and channel = 'email'
      ) t
      on conflict do nothing
      returning id
    `);

    const anonymousPhone = await tx.execute(sql`
      insert into comms_contacts (id, org_id, user_id, phone, source)
      select gen_random_uuid(), org_id, null, address, 'backfill'
      from (
        select distinct org_id, regexp_replace(to_address, '[^0-9]', '', 'g') as address
        from comms_deliveries
        where org_id = ${orgId} and user_id is null and channel = 'sms'
      ) t
      on conflict do nothing
      returning id
    `);

    // B — every historical bounce or complaint, including repeats (the unique key dedupes).
    const suppressions = await tx.execute(sql`
      insert into comms_suppressions (id, org_id, channel, address, reason, provider, provider_event_id)
      select gen_random_uuid(), e.org_id, d.channel,
             ${addressSql(sql`d.to_address`, sql`d.channel`)},
             case when e.event_type = 'complained' then 'complaint' else 'hard_bounce' end,
             d.provider, e.provider_event_id
      from comms_delivery_events e
      join comms_deliveries d on d.id = e.delivery_id
      where e.org_id = ${orgId} and e.event_type in ('bounced', 'complained')
      on conflict do nothing
      returning id
    `);

    // C1 — the old boolean becomes a ledger row, guarded so a real consent row is never overwritten.
    const consents = await tx.execute(sql`
      insert into comms_consents (id, org_id, contact_id, purpose, state, text_version, source, evidence)
      select gen_random_uuid(), p.org_id, c.id, 'marketing',
             case when coalesce((p.preferences -> 'categories' ->> 'marketing')::boolean, false)
                  then 'granted' else 'withdrawn' end,
             'pre-migration', 'migration',
             jsonb_build_object('from', 'notification_preferences')
      from notification_preferences p
      join comms_contacts c on c.org_id = p.org_id and c.user_id = p.user_id
      where p.org_id = ${orgId} and c.deleted_at is null
        and not exists (
          select 1 from comms_consents x
          where x.contact_id = c.id and x.purpose = 'marketing'
        )
      on conflict do nothing
      returning id
    `);

    // C2 — projection, so the send path reads one row. Existing rows win.
    await tx.execute(sql`
      insert into comms_consent_state (contact_id, purpose, state, text_version)
      select contact_id, purpose, state, text_version
      from comms_consents
      where org_id = ${orgId} and purpose = 'marketing' and source = 'migration'
      on conflict (contact_id, purpose) do nothing
    `);

    return {
      contacts: contactsByUser.length + anonymousEmail.length + anonymousPhone.length,
      suppressions: suppressions.length,
      consents: consents.length,
    };
  });
}

/** Every org that has ever sent something — the script iterates this. */
export async function listBackfillOrgs(db: Database, limit = 500): Promise<string[]> {
  const rows = await db.execute(sql`
    select distinct org_id from comms_deliveries order by org_id limit ${limit}
  `);
  return rows.map((row) => String((row as { org_id: string }).org_id));
}
