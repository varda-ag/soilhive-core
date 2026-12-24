/** What a person chose for themselves. A key they never set is absent. openapi.yaml says which keys and values are allowed. */
export interface Preferences {
  /** Whether they get the Notification Emails about their own requests and Invites. */
  notification_emails?: boolean;
}

/** What an absent key means. Every default is here, and none is stored or returned by the API. */
export const DEFAULT_PREFERENCES: Required<Preferences> = {
  notification_emails: true,
};
