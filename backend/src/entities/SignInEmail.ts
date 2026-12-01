import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/** Maps an identity provider `sub` to that person's Sign-in email (docs/adr/0086). */
@Entity('sign_in_emails')
export default class SignInEmailEntity {
  /** The claim as the identity provider sends it. */
  @PrimaryColumn('text')
  sub: string;

  /** A Subject (see normalizeSubject), or null when the id_token had none. Two subs may share one. */
  @Index()
  @Column({ type: 'text', nullable: true })
  email: string | null;

  @CreateDateColumn({ type: 'timestamp' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  updated_at: Date;
}
