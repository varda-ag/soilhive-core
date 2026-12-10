import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import BaseTable from './BaseTable';
import DataFilterEntity from './DataFilter';
import { Capability } from '../types/enums';
import type { UserRequestKind, UserRequestStatus } from '../types/UserRequests';

/** What a person asks of the admins, of one of four kinds (docs/adr/0087). */
@Entity('user_requests')
export default class UserRequestEntity extends BaseTable {
  @PrimaryColumn('uuid', { default: () => 'uuidv7()' })
  id: string;

  @Column({ type: 'text' })
  kind: UserRequestKind;

  /** The requester's Subject, which approving an Access Request grants to. */
  @Column({ type: 'text' })
  requested_by: string;

  /** Asked for on every Dataset of an Access Request; null on the other kinds. */
  @Column({ type: 'jsonb', nullable: true })
  capabilities: Capability[] | null;

  /** Optional on a request for more data, where it says why. */
  @Column({ type: 'text', nullable: true })
  message: string | null;

  /** A request for more data's place, in the requester's words; null on the other kinds. */
  @Column({ type: 'text', nullable: true })
  location_name: string | null;

  /** The Filter a request for more data may carry, of any owner. It can't be deleted while this lasts. */
  @Column({ type: 'uuid', nullable: true })
  filter_id: string | null;

  @ManyToOne(() => DataFilterEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'filter_id' })
  filter: DataFilterEntity | null;

  /** The same Filter without Data type and Data access, which a Map link also names (docs/adr/0089). */
  @Column({ type: 'uuid', nullable: true })
  coverage_filter_id: string | null;

  @ManyToOne(() => DataFilterEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'coverage_filter_id' })
  coverage_filter: DataFilterEntity | null;

  /** What a request for more data asks for; null on the other kinds and on ones sent before SP-6097. */
  @Column({ type: 'text', nullable: true })
  requested_data: string | null;

  // What the requester said about themselves, unchecked. Null when not given.
  @Column({ type: 'text', nullable: true })
  requester_name: string | null;

  /** ISO 3166-1 alpha-2 code of the country the requester lives or works in. */
  @Column({ type: 'text', nullable: true })
  country: string | null;

  @Column({ type: 'text', nullable: true })
  organisation: string | null;

  /** Always with its `http(s)://`. */
  @Column({ type: 'text', nullable: true })
  organisation_website: string | null;

  /** An Access Request's follows its items; any other kind is finished when an admin closes it. */
  @Column({ type: 'text', default: 'pending' })
  status: UserRequestStatus;

  /** The admin's message to the requester when closing; an Access Request keeps one per Dataset. */
  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @Column({ type: 'text', nullable: true })
  closed_by: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  closed_at: Date | null;

  /** Internal to data-admins and super-admins, never shown to the requester. */
  @Column({ type: 'text', nullable: true })
  admin_notes: string | null;

  @Column({ type: 'text', nullable: true })
  admin_notes_updated_by: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  admin_notes_updated_at: Date | null;
}
