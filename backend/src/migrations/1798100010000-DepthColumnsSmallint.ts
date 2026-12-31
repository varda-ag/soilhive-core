import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Depths as smallint, and indexes for Standard Depth Ranges worked out at query time
 *
 * Changing the type rewrites `layers` and rebuilds its indexes, the unique one on its depths included, under an
 * ACCESS EXCLUSIVE lock: reads and writes on `layers` wait until the migrations commit.
 *
 * Both ways lift the connection's 20 s statement_timeout, which counts the wait for that lock as well as the
 * rewrite: a long query on `layers` during a deploy, or a big table, would otherwise stop the backend from starting.
 * SET LOCAL lasts until the transaction ends, so migrations that run after this one in the same transaction have no
 * limit either.
 */
export class DepthColumnsSmallint1798100010000 implements MigrationInterface {
  name = 'DepthColumnsSmallint1798100010000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL statement_timeout = 0`);

    await queryRunner.query(`DROP INDEX IF EXISTS "idx_layers_depthrange"`);

    // A depth outside smallint would make the type change fail halfway with a bare "out of range" error.
    // Fail first, with the counts, so the rows can be fixed.
    await queryRunner.query(
      `DO $$
       DECLARE
         bad_layers bigint;
         bad_raster_layers bigint;
       BEGIN
         SELECT count(*) INTO bad_layers FROM layers
         WHERE min_depth NOT BETWEEN -32768 AND 32767 OR max_depth NOT BETWEEN -32768 AND 32767;
         SELECT count(*) INTO bad_raster_layers FROM raster_layers
         WHERE min_depth NOT BETWEEN -32768 AND 32767 OR max_depth NOT BETWEEN -32768 AND 32767;
         IF bad_layers > 0 OR bad_raster_layers > 0 THEN
           RAISE EXCEPTION 'Depths outside the smallint range (-32768 to 32767 cm): % layers, % raster_layers. Fix them before this migration.',
             bad_layers, bad_raster_layers;
         END IF;
       END $$`,
    );

    await queryRunner.query(
      `ALTER TABLE "layers"
         ALTER COLUMN "min_depth" TYPE smallint USING "min_depth"::smallint,
         ALTER COLUMN "max_depth" TYPE smallint USING "max_depth"::smallint`,
    );
    // Same type in both tables, so one SQL builder serves both
    await queryRunner.query(
      `ALTER TABLE "raster_layers"
         ALTER COLUMN "min_depth" TYPE smallint USING "min_depth"::smallint,
         ALTER COLUMN "max_depth" TYPE smallint USING "max_depth"::smallint`,
    );

    // Twice the depth midpoint. Every range test starts with
    //   (min_depth::int + max_depth::int) >= 2*start AND (min_depth::int + max_depth::int) < 2*end,
    // which never drops a match and can use this index; the query must use this exact expression. The casts
    // keep the sum from overflowing smallint. ANALYZE also keeps statistics on it, so the planner estimates
    // the rows of each range well.
    await queryRunner.query(`CREATE INDEX "IDX_layers_depth_mid" ON "layers" ((min_depth::int + max_depth::int))`);
    // Layers with no recorded depth, which take their Dataset's range: the second arm of the range test
    await queryRunner.query(`CREATE INDEX "IDX_layers_no_depth" ON "layers" ("id") WHERE min_depth IS NULL OR max_depth IS NULL`);

    // Changing a column's type drops its statistics, and the new expression index has none yet
    await queryRunner.query(`ANALYZE "layers"`);
    await queryRunner.query(`ANALYZE "raster_layers"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL statement_timeout = 0`);

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_layers_no_depth"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_layers_depth_mid"`);
    await queryRunner.query(
      `ALTER TABLE "raster_layers"
         ALTER COLUMN "min_depth" TYPE integer,
         ALTER COLUMN "max_depth" TYPE integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "layers"
         ALTER COLUMN "min_depth" TYPE integer,
         ALTER COLUMN "max_depth" TYPE integer`,
    );
    await queryRunner.query(`CREATE INDEX "idx_layers_depthrange" ON "layers" USING gist (int4range(min_depth, max_depth))`);
  }
}
