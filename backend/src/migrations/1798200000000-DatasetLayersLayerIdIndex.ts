import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * An index on dataset_layers (layer_id), which had none. Without it, finding the Layers no DatasetLayer references
 * (the orphan sweep) reads all of dataset_layers, and so does the foreign key check for each Layer it deletes.
 *
 * A plain build, in the migrations' shared transaction: reads go on, writes to dataset_layers (loads, purges, the
 * sweep) wait until it ends.
 */
export class DatasetLayersLayerIdIndex1798200000000 implements MigrationInterface {
  name = 'DatasetLayersLayerIdIndex1798200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 7.6M rows in production: longer than the connection's 20 s. Only for this build; later migrations keep 20 s
    await queryRunner.query(`SET LOCAL statement_timeout = 0`);
    await queryRunner.query(`CREATE INDEX "IDX_dataset_layers_layer_id" ON "dataset_layers" USING btree ("layer_id")`);
    await queryRunner.query(`SET LOCAL statement_timeout TO DEFAULT`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_dataset_layers_layer_id"`);
  }
}
