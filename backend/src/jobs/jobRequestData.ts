import { EntityManager } from 'typeorm';
import { CommonJobData } from '../interfaces/Job';
import { RequestData } from '../interfaces/RequestData';
import { Token } from '../interfaces/Token';
import EntitlementService from '../services/EntitlementService';
import { DELETED_USER, EVERYONE } from '../constants/constants';
import { PG_BOSS_SCHEMA } from '../utils/pgBossSchema';
import { normalizeSubject } from '../utils/auth';

/**
 * The submitter as a job processor acts for them: their Subject and admin flags from the job data,
 * and their local grants only, since a job has no raw token to reach the external endpoint with.
 */
export const jobRequestData = async (entityManager: EntityManager, data: CommonJobData): Promise<RequestData> => {
  const token = { sub: data.created_by ?? undefined, isDataAdmin: data.isDataAdmin, isSuperAdmin: data.isSuperAdmin } as Token;
  const entitlements = await new EntitlementService().getUserEntitlements({ entityManager } as RequestData, data.created_by ?? EVERYONE);
  return { entityManager, token, entitlements };
};

/**
 * Who a job's writes to shared records are recorded under: its submitter, or null when it has none.
 * Call it just before the write. If the job's row is gone, the person was deleted after it started
 * (docs/adr/0097), and writing its `created_by` would bring their name back.
 */
export const jobEditor = async (entityManager: EntityManager, jobId: string, data: CommonJobData): Promise<string | null> => {
  if (!data.created_by) {
    return null;
  }
  const rows: unknown[] = await entityManager.query(`SELECT 1 FROM ${PG_BOSS_SCHEMA}.job WHERE id = $1`, [jobId]);
  return rows.length > 0 ? normalizeSubject(data.created_by) : DELETED_USER;
};
