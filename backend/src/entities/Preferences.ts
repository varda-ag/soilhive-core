import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { Preferences } from '../types/Preferences';

/**
 * What a person chose for themselves, one row each. Preferences only: data that points at other rows, such as
 * Saved Searches, gets a table of its own. Account Deletion must delete the row.
 */
@Entity('preferences')
export default class PreferencesEntity {
  /** The person's Subject, which is always an email (requireEmailSubject). */
  @PrimaryColumn('text')
  subject: string;

  @Column({ type: 'jsonb', default: {} })
  data: Preferences;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
