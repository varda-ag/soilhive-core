import type { EmailEvent } from './enums';

/** The Email Events that go to the Admin Recipients. */
export type AdminEmailEvent = EmailEvent.LOAD_FINISHED | EmailEvent.LOAD_FAILED | EmailEvent.USER_REQUEST_ARRIVED;

/** The Email Events that go to the person they are about. */
export type UserEmailEvent = Exclude<EmailEvent, AdminEmailEvent>;

/**
 * What became of the email about a user-side event. `queued` isn't sent yet: the mail server may still refuse it. The
 * others say why there is none: the deployment can't send email, admins have the event or all emails off, or the person
 * turned off their own.
 */
export type UserEmailOutcome = 'queued' | 'not_set_up' | 'turned_off_by_admin' | 'turned_off_by_recipient';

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

/** The `email-settings` config item, which `PUT /email-settings` replaces as a whole. */
export interface EmailSettings {
  /** The main switch, "Send Notification Emails". */
  enabled: boolean;
  admin_recipients: AdminRecipient[];
  /** One switch per user-side event. A missing one is off. */
  user_events: Partial<Record<UserEmailEvent, boolean>>;
  /** Only the Email Templates admins have changed. An event left out uses its default. */
  templates: Partial<Record<EmailEvent, EmailTemplate>>;
}

/** The body of `PUT /email-settings`. */
export interface EmailSettingsBody extends EmailSettings {
  /** That of the settings this save starts from. With it, a save over newer settings is refused. */
  updated_at?: string | null;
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
  /** When the settings were last saved, or null before the first save. */
  updated_at: string | null;
  /** Whether this deployment can send email at all: SMTP_HOST, SMTP_FROM and APP_BASE_URL are set and usable. */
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
  /** `refused` when the mail server said no, `failed` when it gave no answer or took longer than 10 seconds. */
  result: 'sent' | 'refused' | 'failed';
  to: string;
  /** What the mail server answered, or what went wrong. */
  answer: string;
}
