import type { EmailEvent } from './enums';

/** The Email Events that go to the Admin Recipients. */
export type AdminEmailEvent = EmailEvent.LOAD_FINISHED | EmailEvent.LOAD_FAILED | EmailEvent.USER_REQUEST_ARRIVED;

/** The Email Events that go to the person they are about. */
export type UserEmailEvent = Exclude<EmailEvent, AdminEmailEvent>;

/** An Email Event's subject line and body, with its placeholders written as `{{name}}`. */
export interface EmailTemplate {
  /** Plain text. */
  subject: string;
  /** HTML. */
  body: string;
}

export interface AdminRecipient {
  email: string;
  events: AdminEmailEvent[];
}

/** The `email-settings` config item, and the body of `PUT /email-settings`, which replaces it as a whole. */
export interface EmailSettings {
  /** The main switch, "Send Notification Emails". */
  enabled: boolean;
  admin_recipients: AdminRecipient[];
  /** One switch per user-side event. A missing one is off. */
  user_events: Partial<Record<UserEmailEvent, boolean>>;
  /** Only the Email Templates admins have changed. An event left out uses its default. */
  templates: Partial<Record<EmailEvent, EmailTemplate>>;
}

/** What the settings page needs to know about an Email Event. The same in every deployment. */
export interface EmailEventView {
  event: EmailEvent;
  name: string;
  audience: 'admin' | 'user';
  placeholders: { name: string; description: string }[];
  default_template: EmailTemplate;
}

export interface EmailSettingsView extends EmailSettings {
  user_events: Record<UserEmailEvent, boolean>;
  /** Whether this deployment can send email at all (canSendEmail). */
  can_send: boolean;
  events: EmailEventView[];
}

/** The body of `POST /email-preview` and `POST /email-test`. */
export interface EmailSampleBody {
  event: EmailEvent;
  /** A template not saved yet. Without it, the event's current one. */
  template?: EmailTemplate;
}

export interface EmailPreview {
  subject: string;
  /** The whole email, with the logo inside it. */
  html: string;
}

export interface EmailTestResult {
  /** `refused` when the mail server said no, `failed` when it gave no answer or took longer than a minute. */
  result: 'sent' | 'refused' | 'failed';
  to: string;
  /** What the mail server answered, or what went wrong. */
  answer: string;
}
