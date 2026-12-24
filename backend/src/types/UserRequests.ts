import { Capability } from './enums';

export const USER_REQUEST_KINDS = ['access', 'more_data', 'wrong_data', 'suggestion'] as const;

export type UserRequestKind = (typeof USER_REQUEST_KINDS)[number];

/** Per Subject, for each kind but `access`, which has its one-pending-per-Dataset rule instead. */
export const USER_REQUEST_MAX_PENDING = 10;

/** Per Subject in any 24 hours, over every kind and state, since each request sent may email the Admin Recipients. */
export const USER_REQUEST_MAX_PER_DAY = 20;

/** What an Access Request may ask for (docs/adr/0082). */
export const ACCESS_REQUEST_CAPABILITIES: readonly Capability[] = [Capability.PREVIEW, Capability.DOWNLOAD];

export type UserRequestItemStatus = 'pending' | 'approved' | 'denied' | 'withdrawn';

/** `withdrawn` when its requester withdrew all that was still pending. */
export type UserRequestStatus = 'pending' | 'finished' | 'withdrawn';

export interface UserRequestCreateBody {
  kind: UserRequestKind;
  datasets?: string[];
  /** Access Requests only. */
  capabilities?: Capability[];
  // Optional on a request for more data only
  message?: string;
  // Required on an Access Request only
  requester_name?: string;
  /** ISO 3166-1 alpha-2; user-requests.yaml lists the codes. */
  country?: string;
  organisation?: string;
  /** A bare domain gets `https://`. */
  organisation_website?: string;
  // Requests for more data only, which need the place and what they ask for
  location_name?: string;
  filter_id?: string;
  /** Only with `filter_id`. */
  coverage_filter_id?: string;
  requested_data?: string;
}

export interface AccessRequestDecision {
  dataset: string;
  approve: boolean;
  capabilities?: Capability[];
  reason?: string;
}

export interface UserRequestItemView {
  /** The Dataset's state is shown to admins only: an approval needs it published, private and not archived. */
  dataset: { slug: string; name: string; visibility?: 'public' | 'private'; published?: boolean; archived?: boolean };
  /** Null when the kind decides nothing per Dataset. */
  status: UserRequestItemStatus | null;
  granted: Capability[] | null;
  reason: string | null;
  decided_at: string | null;
  /** Shown to admins only. */
  decided_by?: string | null;
}

export interface UserRequestView {
  id: string;
  kind: UserRequestKind;
  requested_by: string;
  capabilities: Capability[] | null;
  /** Null on Access Requests made before it was required, and on requests for more data sent without one. */
  message: string | null;
  // Null on every kind but `more_data`
  location_name: string | null;
  filter_id: string | null;
  coverage_filter_id: string | null;
  /** Also null on requests for more data sent before SP-6097, which hold it in `message`. */
  requested_data: string | null;
  requester_name: string | null;
  country: string | null;
  organisation: string | null;
  organisation_website: string | null;
  status: UserRequestStatus;
  reason: string | null;
  closed_at: string | null;
  // Shown to admins only
  closed_by?: string | null;
  admin_notes?: string | null;
  admin_notes_updated_by?: string | null;
  admin_notes_updated_at?: string | null;
  created_at: string;
  items: UserRequestItemView[];
}
