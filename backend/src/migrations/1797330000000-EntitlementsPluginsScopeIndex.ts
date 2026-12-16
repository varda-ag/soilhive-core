import { MigrationInterface, QueryRunner } from 'typeorm';

/** Restricted Plugins keep their grants under `plugins` (docs/adr/0092); each scope has its own GIN index (ADR-0032). */
export class EntitlementsPluginsScopeIndex1797330000000 implements MigrationInterface {
  name = 'EntitlementsPluginsScopeIndex1797330000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE INDEX "idx_entitlements_data_plugins_gin" ON "entitlements" USING GIN (("data"->'plugins'))`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "idx_entitlements_data_plugins_gin"`);
  }
}
