import { EntityManager } from 'typeorm';
import { DELETED_USER } from '../constants/constants';
import { isAdminEvent } from '../jobs/notification-email/emailEvents';
import { EmailEvent, JobQueues } from '../types/enums';
import { normalizeSubject } from '../utils/auth';
import { PG_BOSS_SCHEMA } from '../utils/pgBossSchema';

/**
 * The queries of Account Deletion (docs/adr/0097). `person` is every value that may name the person
 * in a row: their Subject, and their `sub`s, which older rows hold instead.
 */

const UNFINISHED_JOB_STATES = ['created', 'retry', 'active'];

/** Queues whose jobs only record who started them. An unfinished one still runs, without the name. */
const BACKGROUND_QUEUES: string[] = [JobQueues.REFRESH_DAI_STATS, JobQueues.FAILED_LOADS];

/** The columns that say who made, edited or decided a row that other people rely on. */
const EDITOR_COLUMNS: [table: string, column: string][] = [
  ['datasets', 'created_by'],
  ['datasets', 'updated_by'],
  ['files', 'created_by'],
  ['files', 'updated_by'],
  ['data_mappings', 'created_by'],
  ['raster_filters', 'created_by'],
  ['invites', 'created_by'],
  ['user_requests', 'closed_by'],
  ['user_requests', 'admin_notes_updated_by'],
  ['user_request_items', 'decided_by'],
];

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';

// A raw UPDATE or DELETE resolves to [rows, rowCount] (TypeORM's postgres driver)
const affectedRows = async (manager: EntityManager, sql: string, parameters: unknown[]): Promise<number> => {
  const [, affected]: [unknown, number] = await manager.query(sql, parameters);
  return affected;
};

/** Every value the person's rows may hold. Several `sub`s share a Subject when they share an email (docs/adr/0086). */
export const findPerson = async (manager: EntityManager, subject: string, callerSub: string): Promise<string[]> => {
  const rows: { id: string }[] = await manager.query(`SELECT "sub" AS id FROM "sign_in_emails" WHERE "email" = $1`, [subject]);
  const subs = [callerSub, ...rows.map(({ id }) => id)];
  return [...new Set([subject, ...subs, ...subs.map(normalizeSubject)])];
};

export interface PersonJob {
  id: string;
  queue: JobQueues;
  unfinished: boolean;
  /** Where an Export left its Bundle. A caller can set it in the request too, so check it with isDownloadPath. */
  download_path: string | null;
}

/** The person's jobs on every queue but BACKGROUND_QUEUES, also on those that `/jobs` doesn't serve. */
export const findPersonJobs = async (manager: EntityManager, person: string[]): Promise<PersonJob[]> =>
  manager.query(
    `SELECT "id", "name" AS queue, "state"::text = ANY($3::text[]) AS unfinished, "data"->>'download_path' AS download_path
     FROM ${PG_BOSS_SCHEMA}.job
     WHERE "data"->>'created_by' = ANY($1::text[]) AND "name" <> ALL($2::text[])`,
    [person, BACKGROUND_QUEUES, UNFINISHED_JOB_STATES],
  );

/** The plugin config items the person holds a grant on, sorted, so two deletions lock them in the same order. */
export const findGrantedPluginConfigs = async (manager: EntityManager, person: string[]): Promise<string[]> => {
  const rows: { key: string }[] = await manager.query(
    `SELECT DISTINCT key
     FROM "entitlements" e, jsonb_object_keys(COALESCE(e."data"->'configs', '{}'::jsonb)) AS key
     WHERE e."id" = ANY($1::text[]) AND key LIKE 'plugin:%'
     ORDER BY key`,
    [person],
  );
  return rows.map(({ key }) => key);
};

/**
 * The `ids` that appear anywhere in a plugin config item's value, as a dashboard names its Filter and
 * its Runs. It searches the whole value because the core doesn't know what a plugin keeps there.
 */
export const findNamedInPluginConfigs = async (manager: EntityManager, ids: string[]): Promise<string[]> => {
  if (ids.length === 0) {
    return [];
  }
  const rows: { id: string }[] = await manager.query(
    `SELECT DISTINCT found.id[1] AS id
     FROM "jsonstorage" s, regexp_matches(s."data"::text, $2, 'g') AS found(id)
     WHERE s."id" LIKE 'plugin:%' AND s."deleted_at" IS NULL AND found.id[1] = ANY($1::text[])`,
    [ids, UUID],
  );
  return rows.map(({ id }) => id);
};

/**
 * Withdraws the pending Invites the person made on config items, as nobody is left who may share
 * those. Deletes the Invites sent to the person, and the records of the Invites they redeemed.
 */
export const deleteInvites = async (manager: EntityManager, person: string[]): Promise<{ withdrawn: number; deleted: number }> => {
  const withdrawn = await affectedRows(
    manager,
    `UPDATE "invites" SET "deleted_at" = now()
     WHERE "created_by" = ANY($1::text[]) AND "deleted_at" IS NULL AND "used_at" IS NULL
       AND COALESCE("grants"->'configs', '{}'::jsonb) <> '{}'::jsonb`,
    [person],
  );
  const deleted = await affectedRows(manager, `DELETE FROM "invites" WHERE "recipient" = ANY($1::text[])`, [person]);
  await affectedRows(manager, `DELETE FROM "invite_redemptions" WHERE "subject" = ANY($1::text[])`, [person]);
  return { withdrawn, deleted };
};

/** The person's User Requests, with their items by cascade. */
export const deleteUserRequests = (manager: EntityManager, person: string[]): Promise<number> =>
  affectedRows(manager, `DELETE FROM "user_requests" WHERE "requested_by" = ANY($1::text[])`, [person]);

export const deleteSavedSearches = (manager: EntityManager, person: string[]): Promise<number> =>
  affectedRows(manager, `DELETE FROM "saved_searches" WHERE "owner" = ANY($1::text[])`, [person]);

/** The ids of the given Runs that no config item gates. An attached Run belongs to its item (docs/adr/0041). */
export const findUnattachedRuns = async (
  manager: EntityManager,
  ids: string[],
): Promise<{ dataRequests: string[]; soilIndexRuns: string[] }> => {
  const dataRequests: { id: string }[] = await manager.query(
    `SELECT "id" FROM "data_requests" WHERE "id" = ANY($1::uuid[]) AND "request"->>'config_id' IS NULL`,
    [ids],
  );
  const soilIndexRuns: { id: string }[] = await manager.query(
    `SELECT "run" AS id FROM "soil_index_runs" WHERE "run" = ANY($1::uuid[]) AND "request"->>'config_id' IS NULL`,
    [ids],
  );
  return { dataRequests: dataRequests.map(({ id }) => id), soilIndexRuns: soilIndexRuns.map(({ id }) => id) };
};

export const deleteDataRequests = (manager: EntityManager, ids: string[]): Promise<number> =>
  affectedRows(manager, `DELETE FROM "data_requests" WHERE "id" = ANY($1::uuid[])`, [ids]);

/** Locks the person's Filters, so nobody can save something that names one from here on. Returns their ids. */
export const lockFilters = async (manager: EntityManager, person: string[]): Promise<string[]> => {
  const rows: { id: string }[] = await manager.query(
    `SELECT "id" FROM "data_filters" WHERE "owner" = ANY($1::text[]) ORDER BY "id" FOR UPDATE`,
    [person],
  );
  return rows.map(({ id }) => id);
};

/**
 * The given Filters that are named by another person's Saved Search or User Request, or by a Run
 * attached to a config item. Call it after deleting the person's own.
 */
export const findFiltersInUse = async (manager: EntityManager, ids: string[]): Promise<string[]> => {
  const rows: { id: string }[] = await manager.query(
    `SELECT f."id" FROM "data_filters" f
     WHERE f."id" = ANY($1::uuid[]) AND (
       EXISTS (SELECT 1 FROM "saved_searches" s WHERE s."filter_id" = f."id" OR s."coverage_filter_id" = f."id")
       OR EXISTS (SELECT 1 FROM "user_requests" r WHERE r."filter_id" = f."id" OR r."coverage_filter_id" = f."id")
       OR f."id"::text IN (
         SELECT unnest(array["request"->>'filter_id', "request"->>'derived_filter_id'])
         FROM "data_requests" WHERE "request"->>'config_id' IS NOT NULL
         UNION
         SELECT unnest(array["request"->>'filter_id', "request"->>'derived_filter_id'])
         FROM "soil_index_runs" WHERE "request"->>'config_id' IS NOT NULL
       )
     )`,
    [ids],
  );
  return rows.map(({ id }) => id);
};

/**
 * Makes the deleted-user marker the owner of the Filters. Clears their hash, because two deleted
 * people's equal Filters would break the unique index on owner and hash (docs/adr/0007).
 */
export const disownFilters = (manager: EntityManager, ids: string[]): Promise<number> =>
  affectedRows(manager, `UPDATE "data_filters" SET "owner" = $2, "filter_hash" = NULL WHERE "id" = ANY($1::uuid[])`, [ids, DELETED_USER]);

/** Their links to UserGeometries go by cascade. The shapes stay: they are shared by content, and name nobody. */
export const deleteFilters = (manager: EntityManager, ids: string[]): Promise<number> =>
  affectedRows(manager, `DELETE FROM "data_filters" WHERE "id" = ANY($1::uuid[])`, [ids]);

/**
 * Puts the deleted-user marker where other people's records name the person, deleted records
 * included. Leaves `updated_at` alone: nobody edited them.
 */
export const anonymizeEditors = async (manager: EntityManager, person: string[]): Promise<number> => {
  let anonymized = 0;
  for (const [table, column] of EDITOR_COLUMNS) {
    anonymized += await affectedRows(manager, `UPDATE "${table}" SET "${column}" = $2 WHERE "${column}" = ANY($1::text[])`, [
      person,
      DELETED_USER,
    ]);
  }
  // Written by the plugin, from the id_token's email as it is spelt there
  anonymized += await affectedRows(
    manager,
    `UPDATE "jsonstorage" SET "data" = jsonb_set("data", '{updated_by}', to_jsonb($2::text))
     WHERE "id" LIKE 'plugin:%' AND jsonb_typeof("data") = 'object' AND lower(trim("data"->>'updated_by')) = ANY($1::text[])`,
    [person.map(value => value.toLowerCase()), DELETED_USER],
  );
  return anonymized;
};

/** Deletes the rows that only say who the person is and what they may do. */
export const deleteIdentity = async (manager: EntityManager, person: string[]): Promise<void> => {
  await manager.query(`DELETE FROM "preferences" WHERE "subject" = ANY($1::text[])`, [person]);
  await manager.query(`DELETE FROM "sign_in_emails" WHERE "sub" = ANY($1::text[]) OR "email" = ANY($1::text[])`, [person]);
  await manager.query(`DELETE FROM "entitlements" WHERE "id" = ANY($1::text[])`, [person]);
};

/**
 * The person's jobs, and the Notification Emails about their own requests, which hold their address.
 * Emails to them as an Admin Recipient stay: the list is the admins' to change.
 *
 * Last in the transaction: pg-boss works on connections of its own, which would wait for these rows.
 */
export const deleteJobs = async (manager: EntityManager, person: string[]): Promise<number> => {
  await manager.query(
    `UPDATE ${PG_BOSS_SCHEMA}.job SET "data" = "data" - 'created_by'
     WHERE "name" = ANY($2::text[]) AND "state"::text = ANY($3::text[]) AND "data"->>'created_by' = ANY($1::text[])`,
    [person, BACKGROUND_QUEUES, UNFINISHED_JOB_STATES],
  );
  const jobs = await affectedRows(manager, `DELETE FROM ${PG_BOSS_SCHEMA}.job WHERE "data"->>'created_by' = ANY($1::text[])`, [person]);
  const emails = await affectedRows(
    manager,
    `DELETE FROM ${PG_BOSS_SCHEMA}.job WHERE "name" = $2 AND "data"->>'event' = ANY($3::text[]) AND "data"->>'to' = ANY($1::text[])`,
    [person, JobQueues.NOTIFICATION_EMAIL, Object.values(EmailEvent).filter(event => !isAdminEvent(event))],
  );
  return jobs + emails;
};
