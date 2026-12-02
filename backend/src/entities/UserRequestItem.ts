import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import UserRequestEntity from './UserRequest';
import DatasetEntity from './Dataset';
import { Capability } from '../types/enums';
import type { UserRequestItemStatus } from '../types/UserRequests';

/**
 * One Dataset a User Request names. Only an Access Request's carry a decision (docs/adr/0087).
 * `requested_by` repeats the request's so a unique index can allow one pending Access Request per
 * Subject per Dataset.
 */
@Entity('user_request_items')
export default class UserRequestItemEntity {
  @PrimaryColumn('uuid')
  request_id: string;

  @PrimaryColumn('uuid')
  dataset_id: string;

  @Column({ type: 'text' })
  requested_by: string;

  /** Null when the request's kind decides nothing per Dataset. */
  @Column({ type: 'text', nullable: true })
  status: UserRequestItemStatus | null;

  /** What an approval granted: the request's capabilities or fewer. */
  @Column({ type: 'jsonb', nullable: true })
  granted: Capability[] | null;

  /** The admin's message with an approval or a denial, shown to the requester. */
  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @Column({ type: 'text', nullable: true })
  decided_by: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  decided_at: Date | null;

  @ManyToOne(() => UserRequestEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'request_id' })
  request: UserRequestEntity;

  @ManyToOne(() => DatasetEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'dataset_id' })
  dataset: DatasetEntity;
}
