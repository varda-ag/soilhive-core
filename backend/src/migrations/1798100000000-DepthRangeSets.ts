import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Depth Range Sets: each version of the Standard Depth Ranges, as their edges. One set is active. 
 * A Layer's range is worked out at query time from a set's edges, never stored, so a set is never 
 * changed or deleted: Filters name it by id from inside their jsonb, where no foreign key can protect it.
 */
export class DepthRangeSets1798100000000 implements MigrationInterface {
  name = 'DepthRangeSets1798100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // A CHECK can't hold a subquery, so the edge rules live in an IMMUTABLE function: one dimension from index 1,
    // no NULL, first edge 0, strictly increasing, at least 2 edges. The last range is open.
    await queryRunner.query(
      `CREATE FUNCTION depth_range_edges_valid(edges smallint[]) RETURNS boolean
       LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
         SELECT array_ndims(edges) = 1
            AND array_lower(edges, 1) = 1
            AND cardinality(edges) >= 2
            AND array_position(edges, NULL) IS NULL
            AND edges[1] = 0
            AND NOT EXISTS (
              SELECT 1 FROM generate_subscripts(edges, 1) AS i WHERE i > 1 AND edges[i] <= edges[i - 1]
            )
       $$`,
    );
    await queryRunner.query(
      `CREATE TABLE "depth_range_sets" (
        "id" integer GENERATED ALWAYS AS IDENTITY,
        "edges" smallint[] NOT NULL,
        "is_active" boolean NOT NULL DEFAULT false,
        "created_by" text,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "activated_at" TIMESTAMP WITH TIME ZONE,
        "superseded_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_depth_range_sets_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_depth_range_sets_edges" CHECK (depth_range_edges_valid("edges")),
        CONSTRAINT "CHK_depth_range_sets_active_activated" CHECK (NOT "is_active" OR "activated_at" IS NOT NULL),
        CONSTRAINT "CHK_depth_range_sets_active_not_superseded" CHECK (NOT ("is_active" AND "superseded_at" IS NOT NULL))
      )`,
    );
    // Only one set is active at a time
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_depth_range_sets_active" ON "depth_range_sets" ("is_active") WHERE "is_active"`);

    // A set's id and edges never change and a set is never deleted. Activating another set only flips
    // is_active and the times, which stay allowed.
    await queryRunner.query(
      `CREATE FUNCTION depth_range_sets_keep() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         RAISE EXCEPTION 'depth_range_sets: % refused. A set''s id and edges never change and a set is never deleted, as Filters name it by id',
           TG_OP
           USING ERRCODE = 'restrict_violation';
       END $$`,
    );
    await queryRunner.query(
      `CREATE TRIGGER trg_depth_range_sets_keep_edges
       BEFORE UPDATE OF "id", "edges" ON "depth_range_sets"
       FOR EACH ROW
       WHEN (OLD."id" IS DISTINCT FROM NEW."id" OR OLD."edges" IS DISTINCT FROM NEW."edges")
       EXECUTE FUNCTION depth_range_sets_keep()`,
    );
    await queryRunner.query(
      `CREATE TRIGGER trg_depth_range_sets_keep_rows
       BEFORE DELETE ON "depth_range_sets"
       FOR EACH ROW EXECUTE FUNCTION depth_range_sets_keep()`,
    );
    await queryRunner.query(
      `CREATE TRIGGER trg_depth_range_sets_no_truncate
       BEFORE TRUNCATE ON "depth_range_sets"
       FOR EACH STATEMENT EXECUTE FUNCTION depth_range_sets_keep()`,
    );

    // The starting set: 0–30, 30–100, 100–200 and 200+ cm.
    await queryRunner.query(
      `INSERT INTO "depth_range_sets" ("edges", "is_active", "activated_at") VALUES ('{0,30,100,200}', true, now())`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Dropping the table fires no DELETE trigger; the triggers go with it.
    await queryRunner.query(`DROP TABLE "depth_range_sets"`);
    await queryRunner.query(`DROP FUNCTION depth_range_sets_keep()`);
    await queryRunner.query(`DROP FUNCTION depth_range_edges_valid(smallint[])`);
  }
}
