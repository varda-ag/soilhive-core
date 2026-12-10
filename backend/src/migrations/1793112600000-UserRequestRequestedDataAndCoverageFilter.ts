import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A request for more data keeps what it asks for apart from its message, and may carry the map's
 * coverage Filter beside the full one, so admins can open it as a Map link (SP-6097). Rows sent
 * before keep both texts in `message`.
 */
export class UserRequestRequestedDataAndCoverageFilter1793112600000 implements MigrationInterface {
  name = 'UserRequestRequestedDataAndCoverageFilter1793112600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // As with filter_id: which kinds take them is the service's rule, and RESTRICT keeps the Filter
    await queryRunner.query(
      `ALTER TABLE "user_requests"
        ADD "requested_data" text,
        ADD "coverage_filter_id" uuid,
        ADD CONSTRAINT "FK_user_requests_coverage_filter_id_data_filters_id"
          FOREIGN KEY ("coverage_filter_id") REFERENCES "data_filters"("id") ON DELETE RESTRICT`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_user_requests_coverage_filter_id" ON "user_requests" ("coverage_filter_id") WHERE "coverage_filter_id" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Takes the foreign key and the index with it
    await queryRunner.query(`ALTER TABLE "user_requests" DROP COLUMN "coverage_filter_id", DROP COLUMN "requested_data"`);
  }
}
