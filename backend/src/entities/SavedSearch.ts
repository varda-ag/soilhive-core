import { Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import DataFilterEntity from './DataFilter';
import type { BoundingBox, SelectionType } from '../types/SavedSearches';

/**
 * A Map link a person keeps under a name, for themselves only (docs/adr/0094). Its columns are the
 * Map link's params (docs/adr/0089).
 *
 * Not a BaseTable: deleting one deletes it, and its times carry their zone. Its indexes, the unique
 * one per owner and Filter included, are the migration's, as on UserRequest.
 */
@Entity('saved_searches')
export default class SavedSearchEntity {
  @PrimaryColumn('uuid', { default: () => 'uuidv7()' })
  id: string;

  /** The Subject that saved it, the only one who can read, change or delete it. */
  @Column({ type: 'text' })
  owner: string;

  @Column({ type: 'text' })
  name: string;

  /** Also listed under Saved searches in the map's filter panel. */
  @Column({ type: 'boolean', default: false })
  show_in_filter_panel: boolean;

  /** The full Filter, of any owner. It can't be deleted while this lasts. */
  @Column({ type: 'uuid' })
  filter_id: string;

  @ManyToOne(() => DataFilterEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'filter_id' })
  filter: DataFilterEntity;

  /** The same Filter without Data type and Data access. */
  @Column({ type: 'uuid' })
  coverage_filter_id: string;

  @ManyToOne(() => DataFilterEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'coverage_filter_id' })
  coverage_filter: DataFilterEntity;

  /** Where the camera was: it places the map only, as the area comes from the Filter. */
  @Column({ type: 'jsonb' })
  bbox: BoundingBox;

  /** Null when nothing was selected: the area is then the Filter's box. */
  @Column({ type: 'text', nullable: true })
  selection_type: SelectionType | null;

  /** The selection's place name, as the map showed it. Only with a selection. */
  @Column({ type: 'text', nullable: true })
  location_name: string | null;

  /** The ticked Datasets' slugs; empty when `all_datasets`. */
  @Column({ type: 'jsonb', default: [] })
  datasets: string[];

  @Column({ type: 'boolean', default: false })
  all_datasets: boolean;

  /** The Dataset list's search text. */
  @Column({ type: 'text', default: '' })
  search: string;

  /** Null when the link didn't say, so the deployment's default applies. */
  @Column({ type: 'boolean', nullable: true })
  coverage_map: boolean | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
