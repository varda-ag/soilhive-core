import type { EntityManager } from 'typeorm';
import { FRONTEND_ROUTES } from '../../constants/frontendRoutes';
import type { NotificationEmailJob } from '../../interfaces/Job';
import PreferencesService from '../../services/PreferencesService';
import type { UserEmailEvent } from '../../types/EmailSettings';
import { EmailEvent } from '../../types/enums';
import type { UserRequestKind } from '../../types/UserRequests';
import { getAppAddress } from '../../utils/app-url';
import { canSendEmail } from '../../utils/email';
import { log } from '../../utils/logger';
import { maskEmail } from '../../utils/mask-email';
import { REQUEST_KIND_NAMES, type EmailValues } from './emailEvents';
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

/** Why no email about the event goes to the person, for the log, or undefined when one does. */
const reasonNotToSend = async (
  entityManager: EntityManager,
  event: UserEmailEvent,
  to: string,
): Promise<'not_set_up' | 'turned_off_by_admin' | 'turned_off_by_recipient' | undefined> => {
  if (!canSendEmail()) {
    return 'not_set_up';
  }
  if (!isUserEventOn(await readEmailSettings(entityManager), event)) {
    return 'turned_off_by_admin';
  }
  return (await preferencesService.hasTurnedOffEmails(entityManager, to)) ? 'turned_off_by_recipient' : undefined;
};

/**
 * Queues an Email Event's email to the one person it is about, in `entityManager`'s transaction. The worker asks again
 * before it sends. It is asked here too so that no job holds a person's address for nothing. The log is then the only
 * record that there was no email.
 */
const enqueueUserEvent = async <Event extends UserEmailEvent>(
  entityManager: EntityManager,
  event: Event,
  to: string,
  valuesFor: (baseUrl: string) => EmailValues[Event],
): Promise<void> => {
  const reason = await reasonNotToSend(entityManager, event, to);
  if (reason) {
    log.info('Notification Email not queued', { event, to: maskEmail(to), reason });
    return;
  }
  // canSendEmail has checked that there is an address
  const values = valuesFor(getAppAddress()!.baseUrl);
  await enqueueNotificationEmail(entityManager, { event, to, values } as NotificationEmailJob);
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
export const enqueueAccessRequestDecided = (entityManager: EntityManager, requester: string, decisions: DatasetDecision[]): Promise<void> =>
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
): Promise<void> =>
  enqueueUserEvent(entityManager, EmailEvent.USER_REQUEST_CLOSED, requester, baseUrl => ({
    request_kind: REQUEST_KIND_NAMES[kind],
    admin_message: message ?? '',
    request_link: `${baseUrl}${REQUEST_ROUTES[kind]}`,
  }));
