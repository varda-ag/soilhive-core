/** openapi.yaml lists the same values. Their labels belong in the frontend (SP-6210), so one can change without touching anyone's answer. */
export type JobRole = 'researcher' | 'farmer' | 'agronomist' | 'government' | 'private_sector' | 'other';

/** What a person chose for themselves. A key they never set is absent. openapi.yaml says which keys and values are allowed. */
export interface Preferences {
  /** Whether they get the Notification Emails about their own requests and Invites. */
  notification_emails?: boolean;
  /** What they say their work is. Null once they clear their answer. */
  job_role?: JobRole | null;
}

/** What an absent key means. Every default is here, and none is stored or returned by the API. */
export const DEFAULT_PREFERENCES: Required<Preferences> = {
  notification_emails: true,
  job_role: null,
};
