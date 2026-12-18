import { MigrationInterface, QueryRunner } from 'typeorm';

/** Saved Searches: a Map link a person keeps under a name (docs/adr/0094). */
export class SavedSearches1797400000000 implements MigrationInterface {
  name = 'SavedSearches1797400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // The Map link's params as columns (docs/adr/0089); which values they take is saved-searches.yaml's
    // rule. RESTRICT: a Filter lasts as long as a Saved Search that names it. With time zone, unlike
    // BaseTable's columns, as the profile shows the time it was saved.
    await queryRunner.query(
      `CREATE TABLE "saved_searches" (
        "id" uuid NOT NULL DEFAULT uuidv7(),
        "owner" text NOT NULL,
        "name" text NOT NULL,
        "show_in_filter_panel" boolean NOT NULL DEFAULT false,
        "filter_id" uuid NOT NULL,
        "coverage_filter_id" uuid NOT NULL,
        "bbox" jsonb NOT NULL,
        "selection_type" text,
        "location_name" text,
        "datasets" jsonb NOT NULL DEFAULT '[]',
        "all_datasets" boolean NOT NULL DEFAULT false,
        "search" text NOT NULL DEFAULT '',
        "coverage_map" boolean,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_saved_searches_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_saved_searches_filter_id_data_filters_id"
          FOREIGN KEY ("filter_id") REFERENCES "data_filters"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_saved_searches_coverage_filter_id_data_filters_id"
          FOREIGN KEY ("coverage_filter_id") REFERENCES "data_filters"("id") ON DELETE RESTRICT
      )`,
    );
    // One per Filter for each owner, and their list
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_saved_searches_owner_filter_id" ON "saved_searches" ("owner", "filter_id")`);
    // So deleting a Filter finds the Saved Searches that name it without reading them all
    await queryRunner.query(`CREATE INDEX "IDX_saved_searches_filter_id" ON "saved_searches" ("filter_id")`);
    await queryRunner.query(`CREATE INDEX "IDX_saved_searches_coverage_filter_id" ON "saved_searches" ("coverage_filter_id")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "saved_searches"`);
  }
}
