import { EntityManager } from 'typeorm';
import { StatusCodes } from 'http-status-codes';
import { PG_BOSS_SCHEMA } from '../utils/pgBossSchema';
import { JobQueues } from '../types/enums';
import { ErrorResponse } from '../utils/error';

/**
 * Refuses with 409 while a queued or running Run takes its Aggregation Units from the Raster Filter
 * (`unit_raster_filter_id`, docs/adr/0083). A finished Run holds nothing back: its Units are stored
 * UserGeometries that never read the Raster Filter again. A Run submitted at the same time as the
 * change still fails cleanly at start, where the Raster Filter is checked again.
 */
export async function assertNoRunUsing(entityManager: EntityManager, id: string): Promise<void> {
  const [{ count }]: [{ count: number }] = await entityManager.query(
    `SELECT count(*)::int AS count FROM ${PG_BOSS_SCHEMA}.job
     WHERE name = ANY($1) AND state IN ('created', 'retry', 'active') AND data->>'unit_raster_filter_id' = $2`,
    [[JobQueues.DATA_REQUESTS, JobQueues.SOIL_INDEXES], id],
  );
  if (count > 0) {
    throw new ErrorResponse(
      `Raster filter '${id}' makes the aggregation areas of ${count} queued or running job(s): try again once they finish`,
      StatusCodes.CONFLICT,
    );
  }
}
