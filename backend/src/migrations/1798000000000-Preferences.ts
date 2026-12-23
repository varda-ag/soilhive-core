import { MigrationInterface, QueryRunner } from 'typeorm';

/** What each person chose for themselves, by Subject: their job role, and whether they get emails about their requests. */
export class Preferences1798000000000 implements MigrationInterface {
  name = 'Preferences1798000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "preferences" (
        "subject" text NOT NULL,
        "data" jsonb NOT NULL DEFAULT '{}',
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_preferences_subject" PRIMARY KEY ("subject")
      )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "preferences"`);
  }
}
