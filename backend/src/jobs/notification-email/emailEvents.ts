import { FRONTEND_ROUTES } from '../../constants/frontendRoutes';
import type { AdminEmailEvent } from '../../types/EmailSettings';
import { EmailEvent } from '../../types/enums';
import { INVITE_DEFAULT_DAYS } from '../../types/Invites';
import type { UserRequestKind } from '../../types/UserRequests';

/**
 * The placeholders each Email Event's template can use, and what goes in them. Plain text, never HTML: fillTemplate
 * escapes it. A link is a full address.
 */
export interface EmailValues {
  [EmailEvent.LOAD_FINISHED]: { dataset_name: string; dataset_link: string };
  [EmailEvent.LOAD_FAILED]: { dataset_name: string; dataset_link: string; reason: string };
  /** Never who made the request or what they wrote: an Admin Recipient may not be allowed to read it. */
  [EmailEvent.USER_REQUEST_ARRIVED]: { request_kind: string; dataset_names: string; request_link: string };
  /**
   * `decisions` has one line for each Dataset decided, then the admin's message if there is one. Datasets that got
   * different messages are apart, with an empty line between them.
   */
  [EmailEvent.ACCESS_REQUEST_DECIDED]: { decisions: string; request_link: string };
  [EmailEvent.USER_REQUEST_CLOSED]: { request_kind: string; admin_message: string; request_link: string };
  [EmailEvent.INVITE_SENT]: { invite_link: string; expires_on: string };
}

/** What `request_kind` says. */
export const REQUEST_KIND_NAMES: Record<UserRequestKind, string> = {
  access: 'Access to private data',
  more_data: 'More data',
  wrong_data: 'Wrong data',
  suggestion: 'Suggestion',
};

interface Placeholder {
  /** For the admin who writes the template. */
  description: string;
  /** Shown in a preview and a test email. `baseUrl` is where the app is served (AppAddress). */
  sample: (baseUrl: string) => string;
}

interface EmailEventInfo<Event extends EmailEvent> {
  /** As the footer and the settings page show it. */
  name: string;
  /** `admin`: the Admin Recipients that chose it. `user`: the person it is about. */
  audience: 'admin' | 'user';
  placeholders: Record<keyof EmailValues[Event], Placeholder>;
}

const DATASET_PLACEHOLDERS: Record<'dataset_name' | 'dataset_link', Placeholder> = {
  dataset_name: { description: 'The name of the dataset', sample: () => 'Soils of Kenya & Uganda' },
  dataset_link: {
    description: 'The address of the dataset in the Admin Portal',
    sample: baseUrl => `${baseUrl}${FRONTEND_ROUTES.ADMIN_DATASET}/soils-of-kenya-uganda`,
  },
};

/** The day in UTC, such as "31 January 2027". */
export const formatDay = (date: Date | number): string =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(date);

/** The day an Invite made now expires. */
const sampleExpiry = (): string => formatDay(Date.now() + INVITE_DEFAULT_DAYS * 24 * 60 * 60 * 1000);

/** Every Email Event, in the order the settings page lists them. */
export const EMAIL_EVENTS: { [Event in EmailEvent]: EmailEventInfo<Event> } = {
  [EmailEvent.LOAD_FINISHED]: {
    name: 'Load finished',
    audience: 'admin',
    placeholders: DATASET_PLACEHOLDERS,
  },
  [EmailEvent.LOAD_FAILED]: {
    name: 'Load failed',
    audience: 'admin',
    placeholders: {
      ...DATASET_PLACEHOLDERS,
      reason: { description: 'Why the load failed', sample: () => 'The file "samples.csv" has no rows' },
    },
  },
  [EmailEvent.USER_REQUEST_ARRIVED]: {
    name: 'User Request arrived',
    audience: 'admin',
    placeholders: {
      request_kind: { description: 'The kind of request', sample: () => REQUEST_KIND_NAMES.access },
      dataset_names: {
        description: 'The datasets the request is about, or "none"',
        sample: () => 'Soils of Kenya & Uganda, Soils of Ghana',
      },
      request_link: {
        description: 'The address of the request in the Admin Portal',
        sample: baseUrl => `${baseUrl}${FRONTEND_ROUTES.ADMIN_ACCESS_REQUESTS}`,
      },
    },
  },
  [EmailEvent.ACCESS_REQUEST_DECIDED]: {
    name: 'Access Request decided',
    audience: 'user',
    placeholders: {
      decisions: {
        description: "Each dataset decided and its outcome, one on each line, then the admin's message if there is one",
        sample: () => 'Soils of Kenya & Uganda: approved\nSoils of Ghana: denied\nThe data of Ghana is not ready to share yet.',
      },
      request_link: {
        description: "The address of the person's request",
        sample: baseUrl => `${baseUrl}${FRONTEND_ROUTES.PROFILE_ACCESS_REQUESTS}`,
      },
    },
  },
  [EmailEvent.USER_REQUEST_CLOSED]: {
    name: 'User Request closed',
    audience: 'user',
    placeholders: {
      request_kind: { description: 'The kind of request', sample: () => REQUEST_KIND_NAMES.more_data },
      admin_message: { description: 'What the admin wrote to the person', sample: () => 'We added the "2024" samples last week.' },
      request_link: {
        description: "The address of the person's request",
        sample: baseUrl => `${baseUrl}${FRONTEND_ROUTES.PROFILE_MORE_DATA_REQUESTS}`,
      },
    },
  },
  [EmailEvent.INVITE_SENT]: {
    name: 'Invite sent',
    audience: 'user',
    placeholders: {
      invite_link: { description: 'The link that redeems the Invite', sample: baseUrl => `${baseUrl}${FRONTEND_ROUTES.INVITE}#sample` },
      expires_on: { description: 'The last day the Invite works', sample: sampleExpiry },
    },
  },
};

export const isAdminEvent = (event: EmailEvent): event is AdminEmailEvent => EMAIL_EVENTS[event].audience === 'admin';

/** Whether `name` is one of the event's placeholders. */
export const hasPlaceholder = (event: EmailEvent, name: string): boolean => Object.hasOwn(EMAIL_EVENTS[event].placeholders, name);

/** A sample value for each of the event's placeholders, for a preview or a test email. */
export const sampleValues = (event: EmailEvent, baseUrl: string): Record<string, string> =>
  Object.fromEntries(Object.entries<Placeholder>(EMAIL_EVENTS[event].placeholders).map(([name, { sample }]) => [name, sample(baseUrl)]));
