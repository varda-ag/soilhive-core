import type { EntityManager } from 'typeorm';
import { FRONTEND_ROUTES } from '../../constants/frontendRoutes';
import type { NotificationEmailJob } from '../../interfaces/Job';
import PreferencesService from '../../services/PreferencesService';
import type { UserEmailEvent, UserEmailOutcome } from '../../types/EmailSettings';
import { EmailEvent } from '../../types/enums';
import type { UserRequestKind } from '../../types/UserRequests';
import { getAppAddress } from '../../utils/app-url';
import { canSendEmail, hasFromAddress } from '../../utils/email';
import { log } from '../../utils/logger';
import { maskEmail } from '../../utils/mask-email';
import { formatDay, REQUEST_KIND_NAMES, type EmailValues } from './emailEvents';
import { isUserEventOn, readEmailSettings } from './emailSettings';
import { enqueueNotificationEmail } from './NotificationEmailJob';

const preferencesService = new PreferencesService();

type OtherKind = Exclude<UserRequestKind, 'access'>;

const REQUEST_ROUTES: Record<OtherKind, string> = {
  more_data: FRONTEND_ROUTES.PROFILE_MORE_DATA_REQUESTS,
  // The profile doesn't show these kinds yet
  wrong_data: FRONTEND_ROUTES.PROFILE_REQUESTS,
  suggestion: FRONTEND_ROUTES.PROFILE_REQUESTS,
};

/** One Dataset of an Access Request, as an admin decided it. */
export interface DatasetDecision {
  dataset_name: string;
  approved: boolean;
  /** What the admin wrote to the requester. */
  message: string | null;
}

/** Why no email about the event goes to the person, or undefined when one does. */
const reasonNotToSend = async (
  entityManager: EntityManager,
  event: UserEmailEvent,
  to: string,
): Promise<Exclude<UserEmailOutcome, 'queued'> | undefined> => {
  // The other emails are queued without SMTP_FROM too, and wait up to a day for it to be fixed. An Invite's creator is
  // told now whether to share the link by hand
  if (!canSendEmail() || (event === EmailEvent.INVITE_SENT && !hasFromAddress())) {
    return 'not_set_up';
  }
  if (!isUserEventOn(await readEmailSettings(entityManager), event)) {
    return 'turned_off_by_admin';
  }
  return (await preferencesService.hasTurnedOffEmails(entityManager, to)) ? 'turned_off_by_recipient' : undefined;
};

/**
 * Queues an Email Event's email to the one person it is about, in `entityManager`'s transaction. The worker asks again
 * before it sends. It is asked here too so that an Invite's creator hears that no email goes out, and so that no job
 * holds a person's address, or an Invite's link, for nothing. The log is then the only record that there was none.
 */
const enqueueUserEvent = async <Event extends UserEmailEvent>(
  entityManager: EntityManager,
  event: Event,
  to: string,
  valuesFor: (baseUrl: string) => EmailValues[Event],
  inviteId?: string,
): Promise<UserEmailOutcome> => {
  const reason = await reasonNotToSend(entityManager, event, to);
  if (reason) {
    log.info('Notification Email not queued', { event, to: maskEmail(to), reason });
    return reason;
  }
  // canSendEmail has checked that there is an address
  const values = valuesFor(getAppAddress()!.baseUrl);
  await enqueueNotificationEmail(entityManager, { event, to, values, ...(inviteId && { invite_id: inviteId }) } as NotificationEmailJob);
  return 'queued';
};

/**
 * One line for each Dataset, with the admin's message under them. Datasets that got different messages are apart, each
 * with its own, so nobody reads a message as being about another Dataset.
 */
const describeDecisions = (decisions: DatasetDecision[]): string => {
  const linesByMessage = new Map<string | null, string[]>();
  for (const { dataset_name, approved, message } of decisions) {
    const line = `${dataset_name}: ${approved ? 'approved' : 'denied'}`;
    linesByMessage.set(message, [...(linesByMessage.get(message) ?? []), line]);
  }
  return [...linesByMessage].map(([message, lines]) => [...lines, ...(message ? [message] : [])].join('\n')).join('\n\n');
};

/** Call it once for each `decide`, in its transaction, with the Datasets that call decided. */
export const enqueueAccessRequestDecided = (
  entityManager: EntityManager,
  requester: string,
  decisions: DatasetDecision[],
): Promise<UserEmailOutcome> =>
  enqueueUserEvent(entityManager, EmailEvent.ACCESS_REQUEST_DECIDED, requester, baseUrl => ({
    decisions: describeDecisions(decisions),
    request_link: `${baseUrl}${FRONTEND_ROUTES.PROFILE_ACCESS_REQUESTS}`,
  }));

/** Call it in the transaction that closes the request. `message` is the admin's, never the requester's own text. */
export const enqueueUserRequestClosed = (
  entityManager: EntityManager,
  requester: string,
  kind: OtherKind,
  message: string | null,
): Promise<UserEmailOutcome> =>
  enqueueUserEvent(entityManager, EmailEvent.USER_REQUEST_CLOSED, requester, baseUrl => ({
    request_kind: REQUEST_KIND_NAMES[kind],
    admin_message: message ?? '',
    request_link: `${baseUrl}${REQUEST_ROUTES[kind]}`,
  }));

/** Call it in the transaction that creates the Invite, which keeps only the token's hash: the link can't be written later. */
export const enqueueInviteSent = (
  entityManager: EntityManager,
  { id, recipient, token, expires_at }: { id: string; recipient: string; token: string; expires_at: string },
): Promise<UserEmailOutcome> => {
  const valuesFor = (baseUrl: string) => ({
    invite_link: `${baseUrl}${FRONTEND_ROUTES.INVITE}#${token}`,
    expires_on: formatDay(new Date(expires_at)),
  });
  return enqueueUserEvent(entityManager, EmailEvent.INVITE_SENT, recipient, valuesFor, id);
};
