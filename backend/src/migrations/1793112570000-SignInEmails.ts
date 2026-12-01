import { MigrationInterface, QueryRunner } from 'typeorm';

/** Maps each identity provider `sub` to that person's Sign-in email (docs/adr/0086). */
export class SignInEmails1793112570000 implements MigrationInterface {
  name = 'SignInEmails1793112570000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "sign_in_emails" (
        "sub" text NOT NULL,
        "email" text,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_sign_in_emails_sub" PRIMARY KEY ("sub")
      )`,
    );
    // Account Deletion finds the subs behind an email
    await queryRunner.query(`CREATE INDEX "IDX_sign_in_emails_email" ON "sign_in_emails" ("email")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "sign_in_emails"`);
  }
}
