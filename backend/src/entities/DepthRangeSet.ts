import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

/**
 * A version of the Standard Depth Ranges, as their edges. One set is active.
 * A Layer's range is worked out at query time from a set's edges, never stored.
 *
 * Never changed or deleted: Filters name a set by id from inside their jsonb, where no foreign key can protect it.
 * Activating another set only changes `is_active` and the times.
 */
@Entity('depth_range_sets')
export default class DepthRangeSetEntity {
  /** Shown as "version N". */
  @PrimaryGeneratedColumn('identity', { generatedIdentity: 'ALWAYS' })
  id: number;

  /** Range starts in cm, from 0 and strictly increasing; each range ends at the next edge and the last is open. */
  @Column({ type: 'smallint', array: true })
  edges: number[];

  @Column({ type: 'boolean', default: false })
  is_active: boolean;

  @Column({ type: 'text', nullable: true })
  created_by: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @Column({ type: 'timestamptz', nullable: true })
  activated_at: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  superseded_at: Date | null;
}
