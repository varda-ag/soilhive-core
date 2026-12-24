import type { UserEmailOutcome } from './EmailSettings';
import { EntitlementScope, type Entitlements } from './Entitlements';
import { Capability } from './enums';

export const INVITE_DEFAULT_DAYS = 7;
export const INVITE_MAX_DAYS = 30;

/** The scopes an Invite may grant in. Not `plugins`, which only a Privileged caller grants (docs/adr/0092). */
export type InviteScope = EntitlementScope.DATASETS | EntitlementScope.CONFIGS;

/** What an Invite may grant, per scope (docs/adr/0082). */
export const INVITE_CAPABILITIES: Record<InviteScope, readonly Capability[]> = {
  [EntitlementScope.DATASETS]: [Capability.PREVIEW, Capability.DOWNLOAD],
  [EntitlementScope.CONFIGS]: [Capability.READ, Capability.WRITE],
};

export type InviteStatus = 'pending' | 'used' | 'expired';

export interface InviteCreateBody {
  grants: Entitlements;
  recipient?: string;
  reusable?: boolean;
  expires_in_days?: number;
}

export interface InviteRedemption {
  subject: string;
  redeemed_at: string;
}

export interface InviteView {
  id: string;
  grants: Entitlements;
  recipient: string | null;
  reusable: boolean;
  status: InviteStatus;
  expires_at: string;
  created_by: string;
  created_at: string;
  redemptions: InviteRedemption[];
}

/** Whether the Invite's recipient gets it by email, and if not, why. */
export type InviteEmailStatus = UserEmailOutcome | 'no_recipient';

/** Only returned once, on creation: the Invite keeps only the token's hash. An emailed one is in the email's job too, until that is deleted. */
export interface InviteCreated extends InviteView {
  token: string;
  email_status: InviteEmailStatus;
}
