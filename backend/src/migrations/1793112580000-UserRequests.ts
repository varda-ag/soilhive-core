import { MigrationInterface, QueryRunner } from 'typeorm';

/** Access Requests become the `access` kind of User Requests (docs/adr/0087). */
export class UserRequests1793112580000 implements MigrationInterface {
  name = 'UserRequests1793112580000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "access_requests" RENAME TO "user_requests"`);
    await queryRunner.query(`ALTER TABLE "access_request_items" RENAME TO "user_request_items"`);
    // To the names the naming strategy gives the new tables
    for (const [table, from, to] of [
      ['user_requests', 'PK_access_requests_id', 'PK_user_requests_id'],
      ['user_request_items', 'PK_access_request_items_request_id_dataset_id', 'PK_user_request_items_request_id_dataset_id'],
      ['user_request_items', 'CHK_access_request_items_status', 'CHK_user_request_items_status'],
      ['user_request_items', 'FK_access_request_items_request_id_access_requests_id', 'FK_user_request_items_request_id_user_requests_id'],
      ['user_request_items', 'FK_access_request_items_dataset_id_datasets_id', 'FK_user_request_items_dataset_id_datasets_id'],
    ]) {
      await queryRunner.query(`ALTER TABLE "${table}" RENAME CONSTRAINT "${from}" TO "${to}"`);
    }
    for (const [from, to] of [
      ['IDX_access_requests_requested_by', 'IDX_user_requests_requested_by'],
      ['UQ_access_request_items_requested_by_dataset_id_pending', 'UQ_user_request_items_requested_by_dataset_id_pending'],
      ['IDX_access_request_items_dataset_id', 'IDX_user_request_items_dataset_id'],
    ]) {
      await queryRunner.query(`ALTER INDEX "${from}" RENAME TO "${to}"`);
    }
    // The admin queue now reads the request's own status
    await queryRunner.query(`DROP INDEX "IDX_access_request_items_pending"`);

    await queryRunner.query(
      `ALTER TABLE "user_requests"
        ADD "kind" text NOT NULL DEFAULT 'access',
        ADD "status" text NOT NULL DEFAULT 'pending',
        ADD "reason" text,
        ADD "closed_by" text,
        ADD "closed_at" TIMESTAMP WITH TIME ZONE,
        ADD "admin_notes" text,
        ADD "admin_notes_updated_by" text,
        ADD "admin_notes_updated_at" TIMESTAMP WITH TIME ZONE,
        ALTER "capabilities" DROP NOT NULL`,
    );
    await queryRunner.query(`ALTER TABLE "user_requests" ALTER "kind" DROP DEFAULT`);
    // As the service derived it before
    await queryRunner.query(
      `UPDATE "user_requests" r SET "status" = CASE
        WHEN EXISTS (SELECT 1 FROM "user_request_items" i WHERE i."request_id" = r."id" AND i."status" = 'pending') THEN 'pending'
        WHEN EXISTS (SELECT 1 FROM "user_request_items" i WHERE i."request_id" = r."id")
          AND NOT EXISTS (SELECT 1 FROM "user_request_items" i WHERE i."request_id" = r."id" AND i."status" <> 'withdrawn') THEN 'withdrawn'
        ELSE 'finished' END`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_requests"
        ADD CONSTRAINT "CHK_user_requests_kind" CHECK ("kind" IN ('access', 'more_data', 'wrong_data', 'suggestion')),
        ADD CONSTRAINT "CHK_user_requests_status" CHECK ("status" IN ('pending', 'finished', 'withdrawn')),
        ADD CONSTRAINT "CHK_user_requests_capabilities" CHECK (("kind" = 'access') = ("capabilities" IS NOT NULL))`,
    );
    await queryRunner.query(`CREATE INDEX "IDX_user_requests_pending" ON "user_requests" ("created_at") WHERE "status" = 'pending'`);

    // Null on the Datasets of the kinds that have no decision to make
    await queryRunner.query(`ALTER TABLE "user_request_items" ALTER "status" DROP NOT NULL, ALTER "status" DROP DEFAULT`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "user_requests" WHERE "kind" <> 'access'`);
    await queryRunner.query(`ALTER TABLE "user_request_items" ALTER "status" SET DEFAULT 'pending', ALTER "status" SET NOT NULL`);
    await queryRunner.query(`DROP INDEX "IDX_user_requests_pending"`);
    await queryRunner.query(
      `ALTER TABLE "user_requests"
        DROP CONSTRAINT "CHK_user_requests_capabilities",
        DROP CONSTRAINT "CHK_user_requests_status",
        DROP CONSTRAINT "CHK_user_requests_kind",
        ALTER "capabilities" SET NOT NULL,
        DROP COLUMN "admin_notes_updated_at",
        DROP COLUMN "admin_notes_updated_by",
        DROP COLUMN "admin_notes",
        DROP COLUMN "closed_at",
        DROP COLUMN "closed_by",
        DROP COLUMN "reason",
        DROP COLUMN "status",
        DROP COLUMN "kind"`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_access_request_items_pending" ON "user_request_items" ("request_id") WHERE "status" = 'pending'`,
    );
    for (const [from, to] of [
      ['IDX_user_requests_requested_by', 'IDX_access_requests_requested_by'],
      ['UQ_user_request_items_requested_by_dataset_id_pending', 'UQ_access_request_items_requested_by_dataset_id_pending'],
      ['IDX_user_request_items_dataset_id', 'IDX_access_request_items_dataset_id'],
    ]) {
      await queryRunner.query(`ALTER INDEX "${from}" RENAME TO "${to}"`);
    }
    for (const [table, from, to] of [
      ['user_requests', 'PK_user_requests_id', 'PK_access_requests_id'],
      ['user_request_items', 'PK_user_request_items_request_id_dataset_id', 'PK_access_request_items_request_id_dataset_id'],
      ['user_request_items', 'CHK_user_request_items_status', 'CHK_access_request_items_status'],
      ['user_request_items', 'FK_user_request_items_request_id_user_requests_id', 'FK_access_request_items_request_id_access_requests_id'],
      ['user_request_items', 'FK_user_request_items_dataset_id_datasets_id', 'FK_access_request_items_dataset_id_datasets_id'],
    ]) {
      await queryRunner.query(`ALTER TABLE "${table}" RENAME CONSTRAINT "${from}" TO "${to}"`);
    }
    await queryRunner.query(`ALTER TABLE "user_request_items" RENAME TO "access_request_items"`);
    await queryRunner.query(`ALTER TABLE "user_requests" RENAME TO "access_requests"`);
  }
}
