import { EmailEvent } from '../../types/enums';
import { escapeHtml } from './emailLayout';

/**
 * The placeholders each Email Event's template can use, and what goes in them. Plain text, never HTML: fillTemplate
 * escapes it. A link is a full address.
 */
export interface EmailValues {
  [EmailEvent.LOAD_FINISHED]: { dataset_name: string; dataset_link: string };
  [EmailEvent.LOAD_FAILED]: { dataset_name: string; dataset_link: string; reason: string };
  /** Never who made the request or what they wrote: an Admin Recipient may not be allowed to read it. */
  [EmailEvent.USER_REQUEST_ARRIVED]: { request_kind: string; dataset_names: string; request_link: string };
  /** `decisions` has one line for each Dataset decided. */
  [EmailEvent.ACCESS_REQUEST_DECIDED]: { decisions: string; request_link: string };
  [EmailEvent.USER_REQUEST_CLOSED]: { request_kind: string; admin_message: string; request_link: string };
  [EmailEvent.INVITE_SENT]: { invite_link: string; expires_on: string };
}

export interface EmailTemplate {
  /** Plain text. */
  subject: string;
  /** HTML. */
  body: string;
}

const link = (placeholder: string, text: string) => `<p><a href="{{${placeholder}}}">${text}</a></p>`;

/** The Email Template of each Email Event. SP-6161 lets admins change them. */
export const EMAIL_TEMPLATES: Record<EmailEvent, EmailTemplate> = {
  [EmailEvent.LOAD_FINISHED]: {
    subject: 'Load finished: {{dataset_name}}',
    body: `<p>The data of {{dataset_name}} is loaded.</p>${link('dataset_link', 'Open the dataset')}`,
  },
  [EmailEvent.LOAD_FAILED]: {
    subject: 'Load failed: {{dataset_name}}',
    body: `<p>The data of {{dataset_name}} could not be loaded.</p><p>{{reason}}</p>${link('dataset_link', 'Open the dataset')}`,
  },
  [EmailEvent.USER_REQUEST_ARRIVED]: {
    subject: 'New request: {{request_kind}}',
    body: `<p>A new request arrived: {{request_kind}}</p><p>Datasets: {{dataset_names}}</p>${link('request_link', 'Open the request')}`,
  },
  [EmailEvent.ACCESS_REQUEST_DECIDED]: {
    subject: 'Your access request has an answer',
    body: `<p>Your access request has an answer:</p><p>{{decisions}}</p>${link('request_link', 'Open your request')}`,
  },
  [EmailEvent.USER_REQUEST_CLOSED]: {
    subject: 'Your request is closed: {{request_kind}}',
    body: `<p>Your request is closed: {{request_kind}}</p><p>{{admin_message}}</p>${link('request_link', 'Open your request')}`,
  },
  [EmailEvent.INVITE_SENT]: {
    subject: 'You have an invite',
    body: `<p>You are invited to use data that is not open to everyone.</p>${link('invite_link', 'Open the invite')}<p>The invite expires on {{expires_on}}.</p>`,
  },
};

/**
 * Puts the values in a template's placeholders: escaped in the body, with their line breaks kept, and on one line in
 * the subject. A placeholder without a value, such as a typo, stays as it is.
 */
export const fillTemplate = ({ subject, body }: EmailTemplate, values: Record<string, string>): EmailTemplate => {
  const fill = (text: string, format: (value: string) => string) =>
    text.replace(/\{\{\s*(\w+)\s*\}\}/g, (placeholder, name) => (Object.hasOwn(values, name) ? format(values[name]!) : placeholder));
  return {
    subject: fill(subject, value => value.replace(/\s+/g, ' ')),
    body: fill(body, value => escapeHtml(value).replace(/\r?\n/g, '<br>')),
  };
};
