import { MigrationInterface, QueryRunner } from 'typeorm';

/** A request for more data names its place and may carry the Filter its map showed (SP-6095). */
export class UserRequestPlaceAndFilter1793112590000 implements MigrationInterface {
  name = 'UserRequestPlaceAndFilter1793112590000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Which kinds take them is the service's rule, not the table's: it may change.
    // RESTRICT: a Filter lasts as long as a request that carries it.
    await queryRunner.query(
      `ALTER TABLE "user_requests"
        ADD "location_name" text,
        ADD "filter_id" uuid,
        ADD CONSTRAINT "FK_user_requests_filter_id_data_filters_id"
          FOREIGN KEY ("filter_id") REFERENCES "data_filters"("id") ON DELETE RESTRICT`,
    );
    // So deleting a Filter finds the requests that carry it without reading them all
    await queryRunner.query(`CREATE INDEX "IDX_user_requests_filter_id" ON "user_requests" ("filter_id") WHERE "filter_id" IS NOT NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Takes the foreign key and the index with it
    await queryRunner.query(`ALTER TABLE "user_requests" DROP COLUMN "filter_id", DROP COLUMN "location_name"`);
  }
}
