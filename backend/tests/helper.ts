import path from 'path';
import { dbRestore } from './db-restore';
import request from 'supertest';
import { app } from '../src/app';
import { exec } from 'child_process';
import { promisify } from 'util';
import { PgBoss } from 'pg-boss';
import { destroyDataSource, getDataSource, initializeSchema, isDBAvailable } from '../src/utils/data-source';
import { sleep } from '../src/utils/utils';
import { signPasswordGrantToken } from '../src/utils/password-grant-key';
import { TOKEN_ISSUER } from '../src/types/enums';
import { schemaForWorker, setupTestEnv, tmpDirForWorker } from './environment';
import assert from 'assert';
import fs, { readFileSync } from 'fs';
import { DataSource, EntityManager, QueryRunner } from 'typeorm';
import { MultiPolygon, Polygon } from 'geojson';
import FilterService from '../src/services/FilterService';
import { DataFilter, FilterCriteria } from '../src/interfaces/DatasetFilter';
import { RequestData } from '../src/interfaces/RequestData';
import { getActiveDepthRangeSet, getFilterDepthRangeSet } from '../src/utils/standardDepthRange';

const execAsync = promisify(exec);

export const startDockerCompose = async () => {
  setupTestEnv();
  const yaml = path.join(__dirname, 'docker-compose.yml');
  await execAsync(`docker compose -f ${yaml} up -d`);
  let count = 0;
  let error: unknown = undefined;
  while (count++ < 60) {
    try {
      const ok = await isDBAvailable();
      if (ok) {
        await initializeSchema();
        return;
      }
    } catch (e) {
      // Ignore, retry
      error = e;
    }
    // Waiting for Postgres to be ready...
    await sleep(500);
  }
  throw new Error('Failed to connect to Dockerized Postgres (is the deamon running?): ' + error);
};

/**
 * Installs pg-boss's own schema for a worker, the way `PG_BOSS_SCHEMA` derives it.
 */
const installPgBossSchema = async (schema: string) => {
  const boss = new PgBoss({
    host: process.env.POSTGRES_HOST!,
    port: Number(process.env.POSTGRES_PORT!),
    user: process.env.POSTGRES_USER!,
    password: process.env.POSTGRES_PASSWORD!,
    database: process.env.POSTGRES_DB!,
    schema: `${schema}_pgboss`,
  });
  boss.on('error', () => {});
  await boss.start();
  await boss.stop({ graceful: false });
};

/**
 * Clears each worker's scratch directory before the workers are forked.
 */
export const resetWorkerTempDirs = (workerCount: number) => {
  for (let id = 1; id <= workerCount; id++) {
    fs.rmSync(tmpDirForWorker(String(id)), { recursive: true, force: true });
  }
};

/**
 * Creates and migrates one schema per Jest worker beyond the first.
 * Worker 1's schema is already done by startDockerCompose, which also creates the postgis,
 * postgis_raster and unaccent extensions in `public` -- the only objects outside its own schema
 * that the migrations touch.
 */
export const initializeWorkerSchemas = async (workerCount: number) => {
  const schemas = Array.from({ length: workerCount }, (_, i) => schemaForWorker(String(i + 1)));
  const original = process.env.POSTGRES_SCHEMA;
  try {
    // One at a time, with POSTGRES_SCHEMA pointed at the target
    for (const schema of schemas.slice(1)) {
      process.env.POSTGRES_SCHEMA = schema;
      await initializeSchema(schema);
    }
  } finally {
    process.env.POSTGRES_SCHEMA = original;
  }
  // pg-boss reads no such variable, so its schemas can go up together.
  await Promise.all(schemas.map(schema => installPgBossSchema(schema)));
};

export const teardown = async () => {
  await destroyDataSource();
};

/**
 * The entity tables plus every table referencing them by foreign key, transitively: the set
 * `TRUNCATE ... CASCADE` reaches. Partitions are left out, a DELETE on the parent covers them.
 * Looked up once per test file.
 */
let tablesToClear: string[] | undefined;

const findTablesToClear = async (dataSource: DataSource): Promise<string[]> => {
  const rows: Array<{ name: string }> = await dataSource.query(
    `
      WITH RECURSIVE reached(oid) AS (
        SELECT unnest($1::regclass[])::oid
        UNION
        SELECT con.conrelid FROM pg_constraint con JOIN reached ON con.confrelid = reached.oid WHERE con.contype = 'f'
      )
      SELECT c.oid::regclass::text AS name FROM reached JOIN pg_class c ON c.oid = reached.oid WHERE NOT c.relispartition`,
    [dataSource.entityMetadatas.map(entity => `"${entity.tableName}"`)],
  );
  return rows.map(row => row.name);
};

/** The starting Depth Range Set, as migration DepthRangeSets1798100000000 seeds it. */
export const STARTING_DEPTH_RANGE_SET = { id: 1, edges: [0, 30, 100, 200] };

/**
 * Puts back the starting Depth Range Set, active, after clearDatabase empties the table: the app needs one
 * active set. The identity sequence is past 1, so sets a test creates get other ids.
 */
const reseedDepthRangeSet = async (manager: EntityManager) => {
  await manager.query(
    `INSERT INTO depth_range_sets (id, edges, is_active, activated_at) OVERRIDING SYSTEM VALUE VALUES ($1, $2::smallint[], true, now())`,
    [STARTING_DEPTH_RANGE_SET.id, STARTING_DEPTH_RANGE_SET.edges],
  );
};

export const clearDatabase = async () => {
  assert(
    process.env.POSTGRES_SCHEMA?.startsWith('testschema'),
    `clearDatabase can only be run on a test schema, got '${process.env.POSTGRES_SCHEMA}'`,
  );
  const dataSource = await getDataSource();
  tablesToClear ??= await findTablesToClear(dataSource);
  // Tables that may not exist: to_regclass gives NULL for those
  const optional: Array<{ name: string | null }> = await dataSource.query(`SELECT to_regclass(t)::text AS name FROM unnest($1::text[]) t`, [
    RASTER_FIXTURE_TABLES,
  ]);
  const toDelete = [...tablesToClear, ...optional.map(({ name }) => name).filter(name => name !== null)];

  // DELETE, not TRUNCATE: TRUNCATE recreates the files of every table and index, about 1-3s per call on the
  // emulated (amd64) test Postgres, while DELETE on the few rows a test leaves takes milliseconds.
  // The replica role skips FK triggers, so the tables can be emptied in any order. It also skips the triggers
  // that keep depth_range_sets rows, so the DELETE empties that table too.
  await dataSource.transaction(async manager => {
    await manager.query(`SET LOCAL session_replication_role = replica`);
    await manager.query(toDelete.map(table => `DELETE FROM ${table};`).join('\n'));
    await reseedDepthRangeSet(manager);
  });

  // Drop raw data tables, and the per-Run soil index partitions: the DELETE above empties them, but
  // only deleting a Run through the app drops its partitions, and the worker schemas outlive the run
  const tables: Array<{ name: string }> = await dataSource.query(
    `
      SELECT c.oid::regclass::text AS name
      FROM pg_class c
      WHERE c.relnamespace = to_regnamespace($1)
        AND c.relkind = 'r'
        AND (
          c.relname LIKE 'file\\_%\\_raw' ESCAPE '\\'
          OR c.oid IN (SELECT inhrelid FROM pg_inherits WHERE inhparent IN (to_regclass('soil_index'), to_regclass('soil_index_tiles')))
        )`,
    [process.env.POSTGRES_SCHEMA],
  );
  if (tables.length > 0) {
    await dataSource.query(`DROP TABLE IF EXISTS ${tables.map(({ name }) => name).join(', ')} CASCADE`);
  }
};

export const getTableColumns = async (tableName: string): Promise<Array<{ column_name: string; data_type: string }>> => {
  const dataSource = await getDataSource();
  const result = await dataSource.query(
    `
      SELECT column_name, data_type
      FROM information_schema.columns
      WHERE table_schema = $1
        AND table_name = $2`,
    [process.env.POSTGRES_SCHEMA, tableName],
  );
  return result;
};

export const getSuperAdminToken = async (): Promise<string> => {
  return getToken('superadmin');
};

export const getDataAdminToken = async (): Promise<string> => {
  return getToken('dataadmin');
};

/**
 * Signs a token for a non-admin caller with an explicitly chosen sub and email.
 *
 * Password auth only mints super-admin and data-admin tokens, and both bypass entitlement
 * checks outright — so any entitlement test driven by getDataAdminToken passes vacuously.
 * The two claims are kept deliberately distinct by callers: the Subject is the email, and
 * a test whose sub and email are the same string cannot detect a regression to sub-keying.
 */
export const getUserToken = (sub: string, email: string): string => {
  setupTestEnv(); // Guarantees SELF_SIGNING_SECRET, which the Password-grant key is derived from
  return signPasswordGrantToken({ sub, email, email_verified: true, scope: 'user', iss: TOKEN_ISSUER }, 3600);
};

/** A person's token from an identity provider that leaves `email` out of access tokens: their Subject is `sub`. */
export const getUserTokenWithoutEmail = (sub: string): string => {
  setupTestEnv();
  return signPasswordGrantToken({ sub, scope: 'user', iss: TOKEN_ISSUER }, 3600);
};

/** A Machine caller's token: its Subject is `clientId`, and the `email` it carries is ignored. */
export const getMachineToken = (clientId: string): string => {
  setupTestEnv();
  const claims = { sub: `${clientId}-sub`, email: `${clientId}@example.com`, gty: 'client_credentials', client_id: clientId };
  return signPasswordGrantToken({ ...claims, scope: 'user', iss: TOKEN_ISSUER }, 3600);
};

const getToken = async (password: string): Promise<string> => {
  const res = await request(app).post('/oauth/token').type('form').send({
    grant_type: 'password',
    username: 'mock',
    password: password,
  });
  assert(res.body.access_token, `There was an error getting the test access token: ${res.body.detail}`);
  return res.body.access_token;
};

/**
 * Raster filter fixture tables, restored once per run and copied into the test schema on demand.
 */
const RASTER_FIXTURE_TABLES = ['land_cover', 'soil_groups'] as const;

/** Schema holding the pristine, read-only copy the per-test copies are cloned from. */
const RASTER_FIXTURE_SCHEMA = 'testfixtures';

const RASTER_DUMP_SCHEMA = 'testschema';

/**
 * Restores the raster filter dumps once per run into {@link RASTER_FIXTURE_SCHEMA}.
 */
export const loadRasterFilterFixtures = async (): Promise<void> => {
  const dataSource = await getDataSource();
  await dataSource.query(`CREATE SCHEMA IF NOT EXISTS "${RASTER_DUMP_SCHEMA}"`);
  await dataSource.query(`CREATE SCHEMA IF NOT EXISTS "${RASTER_FIXTURE_SCHEMA}"`);
  for (const table of RASTER_FIXTURE_TABLES) {
    const dump = path.join(__dirname, `./assets/${table}/${table}.dump`);
    await dataSource.query(`DROP TABLE IF EXISTS "${RASTER_FIXTURE_SCHEMA}"."${table}" CASCADE`);
    let restoreError: unknown;
    await dbRestore(dump).catch(e => {
      restoreError = e;
    });
    const [{ restored }] = await dataSource.query(
      `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2) AS restored`,
      [RASTER_DUMP_SCHEMA, table],
    );
    if (!restored) {
      throw new Error(`Failed to restore raster filter fixture '${table}' from ${dump}: ${restoreError}`);
    }
    await dataSource.query(`ALTER TABLE "${RASTER_DUMP_SCHEMA}"."${table}" SET SCHEMA "${RASTER_FIXTURE_SCHEMA}"`);
  }
  // The worker schemas are all suffixed, so the bare name is only ever the restore's landing zone.
  // Dropping it also clears out the single shared schema the suite used before it ran per worker.
  assert(
    process.env.POSTGRES_SCHEMA !== RASTER_DUMP_SCHEMA,
    `The dump landing schema '${RASTER_DUMP_SCHEMA}' is in use as POSTGRES_SCHEMA and would be dropped`,
  );
  await dataSource.query(`DROP SCHEMA IF EXISTS "${RASTER_DUMP_SCHEMA}" CASCADE`);
};

/**
 * Gives the current test its own copy of the raster filter tables.
 */
export const addRasterFilterData = async (): Promise<void> => {
  const dataSource = await getDataSource();
  for (const table of RASTER_FIXTURE_TABLES) {
    await dataSource.query(`DROP TABLE IF EXISTS "${table}" CASCADE`);
    await dataSource.query(`CREATE TABLE "${table}" (LIKE "${RASTER_FIXTURE_SCHEMA}"."${table}" INCLUDING ALL)`);
    await dataSource.query(`INSERT INTO "${table}" SELECT * FROM "${RASTER_FIXTURE_SCHEMA}"."${table}"`);
  }
};

export const addRasterFilterMappings = async (): Promise<void> => {
  const landCoverMappingsFile = path.join(__dirname, './assets/land_cover/land_cover.mappings');
  const soilGroupsMappingsFile = path.join(__dirname, './assets/soil_groups/soil_groups.mappings');
  const dataSource = await getDataSource();
  const landCoverSql = readFileSync(landCoverMappingsFile, 'utf8');
  await dataSource.query(landCoverSql);
  const soilGroupsSql = readFileSync(soilGroupsMappingsFile, 'utf8');
  await dataSource.query(soilGroupsSql);
  // Also create empty table to have the filter enabled
  await dataSource.query('CREATE TABLE IF NOT EXISTS land_cover();');
  await dataSource.query('CREATE TABLE IF NOT EXISTS soil_groups();');
};

export const addRasterFilters = async (): Promise<void> => {
  const dataSource = await getDataSource();
  await dataSource.query(`
      INSERT INTO "raster_filters" (id,name,description,active) VALUES ('land_cover','Land cover','The Copernicus Global Land Service (CGLS) provides a series of biogeophysical products (i.e. Leaf Area Index, Land Surface Temperature, soil moisture, etc.) on the status and evolution of land surface at global scale.', true);
      INSERT INTO "raster_filters" (id,name,description,active) VALUES ('agroecological_zones', 'Agroecological zones', 'The Food and Agriculture Organization of the United Nations (FAO) and the International Institute for Applied Systems Analysis (IIASA) have cooperated over several decades to develop and implement the Agro-Ecological Zones (AEZ) modeling framework and databases. AEZ relies on well-established land evaluation principles to assess natural resources for finding suitable agricultural land utilization options. Compilation of an AEZ agro-climatic inventory using several climatic variables (e.g. temperature, precipitation, sunshine fraction, relative humidity) gives a <strong>general characterization of climatic resources, signifies their suitability for agricultural use and provides data and indicators related to climatic requirements of crop growth, development and yield formation. Source: © FAO, 2021. Global Agro-Ecological Zones v4', true);
      INSERT INTO "raster_filters" (id,name,description,active) VALUES ('soil_groups', 'Soil Groups', 'This filter refers to the categories defined by the WRB, an international soil classification system developed by the IUSS. These groups classify soils based on their physical and chemical properties, providing a standardized framework for naming soils and creating legends for soil maps. FAO & IIASA. 2023. Harmonized World Soil Database version 2.0. Rome and Laxenburg.', true);
    `);
};

/**
 * A Raster Filter with one label and an empty table of its name: enabled, and active when `active`.
 * Enough for checks that read the catalog, not for reading pixels.
 */
export const addLabelledRasterFilter = async (id: string, active: boolean): Promise<void> => {
  const dataSource = await getDataSource();
  await dataSource.query(
    `INSERT INTO "raster_filters" (id, name, description, active, mappings)
     VALUES ($1, $1, '', $2, '{"1": "Cropland"}') ON CONFLICT (id) DO NOTHING`,
    [id, active],
  );
  await dataSource.query(`CREATE TABLE IF NOT EXISTS "${id}" ()`);
};

/**
 * An active categorical Raster Filter over `grid`, a raster of 1° pixels in EPSG:4326 whose
 * top-left corner is (0, number of rows), with 0 as nodata. Each of `overviews` gets an `o_<f>_`
 * table of pixels f times larger, holding the top-left value of each f × f block.
 */
export const addCategoricalRasterFilter = async (
  id: string,
  grid: number[][],
  mappings: Record<string, string>,
  overviews: number[] = [],
): Promise<void> => {
  const dataSource = await getDataSource();
  const coarsen = (factor: number) => grid.filter((_, r) => r % factor === 0).map(row => row.filter((_, c) => c % factor === 0));
  const tables: [string, number, number[][]][] = [
    [id, 1, grid],
    ...overviews.map((f): [string, number, number[][]] => [`o_${f}_${id}`, f, coarsen(f)]),
  ];
  for (const [table, factor, values] of tables) {
    await dataSource.query(`DROP TABLE IF EXISTS "${table}"`);
    await dataSource.query(`CREATE TABLE "${table}" (rid serial PRIMARY KEY, rast raster)`);
    await dataSource.query(
      `INSERT INTO "${table}" (rast)
       SELECT ST_SetValues(
         ST_AddBand(ST_MakeEmptyRaster($1, $2, 0, $3, $4, -$4::float8, 0, 0, 4326), '8BUI'::text, 0, 0),
         1, 1, 1, $5::float8[])`,
      [values[0]!.length, values.length, grid.length, factor, values],
    );
  }
  await dataSource.query(
    `INSERT INTO "raster_filters" (id, name, description, active, mappings, resolution_m)
     VALUES ($1, $1, '', true, $2::jsonb, 111320)
     ON CONFLICT (id) DO UPDATE SET active = true, mappings = EXCLUDED.mappings`,
    [id, JSON.stringify(mappings)],
  );
};

/**
 * Builds a DataFilter for `geometry`, storing it through the same path as a real filter submission. Its
 * depth_ranges set is loaded as getFilterById loads it.
 */
export const makeFilter = async (
  entityManager: EntityManager,
  geometry?: Polygon | MultiPolygon,
  parameters: FilterCriteria = {},
): Promise<DataFilter> => {
  const depthRangeSet = (await getFilterDepthRangeSet(entityManager, parameters)) ?? (await getActiveDepthRangeSet(entityManager));
  if (!geometry) return { geometryIds: [], parameters, area: 0, depthRangeSet };
  const { id, area } = await new FilterService().insertUserGeometry({ entityManager, entitlements: {} } as RequestData, geometry);
  return { geometryIds: [id], parameters, area: Number(area), depthRangeSet };
};

/**
 * Calls `run` as soon as this query runner's connection is sent `command`, or, with 'done', once Postgres
 * has done it and before anything else can react to that.
 */
export const onTransactionEnd = async (
  queryRunner: QueryRunner,
  command: 'COMMIT' | 'ROLLBACK',
  moment: 'sent' | 'done',
  run: () => void,
): Promise<void> => {
  const client: { query?: (...args: unknown[]) => Promise<unknown> } = await queryRunner.connect();
  const query = client.query!;
  client.query = (...args) => {
    const result = query.apply(client, args);
    if (args[0] === command) {
      delete client.query; // the prototype's again
      if (moment === 'sent') {
        run();
      } else {
        result.then(run, run);
      }
    }
    return result;
  };
};
