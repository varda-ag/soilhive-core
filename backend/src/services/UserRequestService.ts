import { StatusCodes } from 'http-status-codes';
import { QueryFailedError } from 'typeorm';
import { THEME_CONFIG_ID } from '../constants/constants';
import { JsonStorage } from '../entities/JsonStorage';
import UserRequestEntity from '../entities/UserRequest';
import UserRequestItemEntity from '../entities/UserRequestItem';
import { RequestData } from '../interfaces/RequestData';
import { enqueueUserRequestArrived } from '../jobs/notification-email/adminEmailEvents';
import { enqueueAccessRequestDecided, enqueueUserRequestClosed, type DatasetDecision } from '../jobs/notification-email/userEmailEvents';
import { IngestionStatus } from '../types/data';
import { Capability } from '../types/enums';
import {
  ACCESS_REQUEST_CAPABILITIES,
  USER_REQUEST_MAX_PENDING,
  USER_REQUEST_MAX_PER_DAY,
  type AccessRequestDecision,
  type UserRequestCreateBody,
  type UserRequestItemStatus,
  type UserRequestKind,
  type UserRequestView,
} from '../types/UserRequests';
import { datasetCapabilities, datasetExistsFor, getSubject, isPrivilegedCaller, requireEmailSubject, subjectOf } from '../utils/auth';
import { ErrorResponse } from '../utils/error';
import EntitlementService from './EntitlementService';

const entitlementService = new EntitlementService();

type OtherKind = Exclude<UserRequestKind, 'access'>;

/** Each kind but `access` is taken only while its key under `userRequests` in the theme config is true. */
const KIND_SWITCHES: Record<OtherKind, string> = { more_data: 'moreData', wrong_data: 'wrongData', suggestion: 'suggestion' };

const KIND_NAMES: Record<UserRequestKind, string> = {
  access: 'access requests',
  more_data: 'requests for more data',
  wrong_data: 'wrong data reports',
  suggestion: 'suggestions',
};

interface DatasetRow {
  named: string;
  id: string;
  slug: string;
  name: string;
  visibility: 'public' | 'private';
  status: IngestionStatus;
  allow_access_requests: boolean;
}

interface ItemRow {
  request_id: string;
  dataset_id: string;
  status: UserRequestItemStatus | null;
  granted: Capability[] | null;
  reason: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  dataset_slug: string;
  dataset_name: string;
  dataset_visibility: 'public' | 'private';
  dataset_status: IngestionStatus;
  dataset_archived: boolean;
}

const conflict = (message: string) => new ErrorResponse(message, StatusCodes.CONFLICT);

const invalid = (message: string) => new ErrorResponse(message, StatusCodes.BAD_REQUEST);

const notFound = () => new ErrorResponse('Request not found', StatusCodes.NOT_FOUND);

/** Trimmed, or null when blank and not required. */
const textOf = (value: string | undefined, field: string, required: boolean): string | null => {
  const trimmed = value?.trim();
  if (!trimmed && required) {
    throw invalid(`${field} is required and must not be blank`);
  }
  return trimmed || null;
};

/**
 * The admin's message to the requester, trimmed, or null when blank. Half an emoji, as left by a client that cuts a text
 * at a fixed length, becomes �, as it does in the column: the email's job is JSON, and Postgres refuses it there.
 */
const messageOf = (reason: string | undefined): string | null => reason?.toWellFormed().trim() || null;

/** Admins open it as a link, so only http(s) with a dotted host; a bare domain gets `https://`. */
const websiteOf = (value: string | undefined): string | null => {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }
  let url: URL | undefined;
  try {
    url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    // Left undefined, refused below
  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.')) {
    throw invalid('organisation_website must be a website address');
  }
  return url.href;
};

const UNIQUE_VIOLATION = '23505';

const sortedUnique = (capabilities: Capability[]): Capability[] => [...new Set(capabilities)].sort();

/** User Requests: a person asks the admins for access, more data, a fix or a change (docs/adr/0087). */
export default class UserRequestService {
  createUserRequest = async (requestData: RequestData, body: UserRequestCreateBody): Promise<UserRequestView> => {
    const { kind } = body;
    if (kind === 'access' && isPrivilegedCaller(requestData.token)) {
      throw invalid('An admin already has access to every Dataset');
    }
    // The requester comes back under this Subject for the answer, and an approval grants to it (docs/adr/0081)
    const subject = requireEmailSubject(requestData, kind === 'access' ? 'ask for access' : 'send a request');
    if (kind !== 'access') {
      await this.assertKindTaken(requestData, kind);
    }
    const capabilities = this.capabilitiesOf(body);
    const moreData = await this.moreDataOf(requestData, body);
    // user-requests.yaml checks lengths and the country code
    const required = kind === 'access';
    if (required && !body.country) {
      throw invalid('country is required');
    }
    const details = {
      // A request for more data says what it wants in requested_data, and why only if it wants to
      message: textOf(body.message, 'message', kind !== 'more_data'),
      requester_name: textOf(body.requester_name, 'requester_name', required),
      country: body.country ?? null,
      organisation: textOf(body.organisation, 'organisation', required),
      organisation_website: websiteOf(body.organisation_website),
    };
    const datasets = await this.datasetsOf(requestData, body, capabilities);

    await this.assertBelowDailyLimit(requestData, subject);
    if (kind === 'access') {
      await this.assertNonePending(requestData, subject, datasets);
    } else {
      await this.assertBelowCap(requestData, subject, kind);
    }

    const manager = requestData.entityManager;
    const { raw } = await manager
      .createQueryBuilder()
      .insert()
      .into(UserRequestEntity)
      .values({ kind, requested_by: subject, capabilities, ...moreData, ...details })
      .returning('*')
      .execute();
    const request = raw[0] as UserRequestEntity;
    if (datasets.length > 0) {
      try {
        await manager
          .createQueryBuilder()
          .insert()
          .into(UserRequestItemEntity)
          .values(
            datasets.map(dataset => ({
              request_id: request.id,
              dataset_id: dataset.id,
              requested_by: subject,
              status: kind === 'access' ? ('pending' as const) : null,
            })),
          )
          .execute();
      } catch (error) {
        // An Access Request for the same Dataset that committed after the check above
        if (error instanceof QueryFailedError && (error.driverError as { code?: string }).code === UNIQUE_VIOLATION) {
          throw conflict('You already asked for access to one of these Datasets');
        }
        throw error;
      }
    }
    await enqueueUserRequestArrived(
      manager,
      kind,
      datasets.map(({ name }) => name),
    );
    return (await this.views(requestData, [request], false))[0]!;
  };

  /** The caller's own requests, newest first. */
  listMine = async (requestData: RequestData): Promise<UserRequestView[]> => {
    const requests = await requestData.entityManager
      .getRepository(UserRequestEntity)
      .find({ where: { requested_by: getSubject(requestData) }, order: { created_at: 'DESC' } });
    return this.views(requestData, requests, false);
  };

  /**
   * For admins: the requests still pending, oldest first, or, newest first, every pending one
   * however old plus the latest 200 of every state.
   */
  listForAdmins = async (requestData: RequestData, status: 'pending' | 'all', kind?: UserRequestKind): Promise<UserRequestView[]> => {
    const query = requestData.entityManager.getRepository(UserRequestEntity).createQueryBuilder('request');
    if (status === 'pending') {
      query.where(`request.status = 'pending'`).orderBy('request.created_at', 'ASC');
    } else {
      const latest = query.subQuery().select('latest.id').from(UserRequestEntity, 'latest').orderBy('latest.created_at', 'DESC').limit(200);
      if (kind) {
        latest.where('latest.kind = :kind');
      }
      query.where(`(request.status = 'pending' OR request.id IN ${latest.getQuery()})`).orderBy('request.created_at', 'DESC');
    }
    if (kind) {
      query.andWhere('request.kind = :kind', { kind });
    }
    return this.views(requestData, await query.getMany(), true);
  };

  /**
   * Decides some of an Access Request's Datasets. An approval grants to the requester's Subject
   * straight away, and only on a Dataset still published, private and not archived; a denial always
   * goes through. Either one keeps the admin's `reason` for the requester. A Dataset already
   * decided is a 409, so two admins can't both decide it.
   */
  decide = async (requestData: RequestData, id: string, decisions: AccessRequestDecision[]): Promise<UserRequestView> => {
    const manager = requestData.entityManager;
    const request = await this.lockRequest(requestData, id);
    if (request.kind !== 'access') {
      throw invalid('Only an access request is decided Dataset by Dataset: close this one instead');
    }
    const capabilities = request.capabilities ?? [];
    const items = await this.items(requestData, [id]);
    const decidedBy = getSubject(requestData);
    const decided: DatasetDecision[] = [];
    for (const decision of decisions) {
      const item = items.find(candidate => candidate.dataset_slug === decision.dataset);
      if (!item) {
        throw new ErrorResponse(`'${decision.dataset}' is not in this access request`, StatusCodes.NOT_FOUND);
      }
      const granted = decision.approve ? sortedUnique(decision.capabilities ?? capabilities) : null;
      if (granted && (granted.length === 0 || !granted.every(capability => capabilities.includes(capability)))) {
        throw invalid('An approval grants what was asked for, or less');
      }
      const slug = granted ? await this.lockApprovableDataset(requestData, item.dataset_id) : null;
      const message = messageOf(decision.reason);
      // A raw UPDATE resolves to [rows, rowCount] (TypeORM's postgres driver)
      const [, updated]: [unknown, number] = await manager.query(
        `UPDATE user_request_items
         SET status = $3, granted = $4::jsonb, reason = $5, decided_by = $6, decided_at = now()
         WHERE request_id = $1 AND dataset_id = $2 AND status = 'pending'`,
        [id, item.dataset_id, decision.approve ? 'approved' : 'denied', granted ? JSON.stringify(granted) : null, message, decidedBy],
      );
      if (updated === 0) {
        throw conflict(`'${item.dataset_name}' was already decided`);
      }
      if (granted && slug) {
        await entitlementService.grantTo(requestData, request.requested_by, { datasets: { [slug]: granted } });
      }
      decided.push({ dataset_name: item.dataset_name, approved: decision.approve, message });
    }
    await this.settleAccessStatus(requestData, [id]);
    await enqueueAccessRequestDecided(manager, request.requested_by, decided);
    return this.viewForAdmins(requestData, id);
  };

  /** Finishes a request of any kind but `access`, with the admin's message for the requester. */
  close = async (requestData: RequestData, id: string, reason: string | undefined): Promise<UserRequestView> => {
    const request = await this.lockRequest(requestData, id);
    if (request.kind === 'access') {
      throw invalid('An access request is finished by deciding its Datasets');
    }
    if (request.status !== 'pending') {
      throw conflict(request.status === 'withdrawn' ? 'Its requester withdrew this request' : 'This request is already closed');
    }
    const message = messageOf(reason);
    await requestData.entityManager.query(
      `UPDATE user_requests SET status = 'finished', reason = $2, closed_by = $3, closed_at = now(), updated_at = now() WHERE id = $1`,
      [id, message, getSubject(requestData)],
    );
    await enqueueUserRequestClosed(requestData.entityManager, request.requested_by, request.kind, message);
    return this.viewForAdmins(requestData, id);
  };

  /** In any state; the last write wins. Blank clears them. */
  setAdminNotes = async (requestData: RequestData, id: string, adminNotes: string): Promise<UserRequestView> => {
    const [, updated]: [unknown, number] = await requestData.entityManager.query(
      `UPDATE user_requests SET admin_notes = $2, admin_notes_updated_by = $3, admin_notes_updated_at = now() WHERE id = $1`,
      [id, adminNotes.trim() || null, getSubject(requestData)],
    );
    if (updated === 0) {
      throw notFound();
    }
    return this.viewForAdmins(requestData, id);
  };

  /** The requester withdraws whatever in it is still pending. */
  withdraw = async (requestData: RequestData, id: string): Promise<void> => {
    const manager = requestData.entityManager;
    const request = await this.lockRequest(requestData, id);
    if (request.requested_by !== subjectOf(requestData)) {
      throw notFound();
    }
    if (request.status !== 'pending') {
      throw conflict('Nothing in this request is still pending');
    }
    if (request.kind === 'access') {
      await manager.query(`UPDATE user_request_items SET status = 'withdrawn' WHERE request_id = $1 AND status = 'pending'`, [id]);
      await this.settleAccessStatus(requestData, [id]);
    } else {
      await manager.query(`UPDATE user_requests SET status = 'withdrawn', updated_at = now() WHERE id = $1`, [id]);
    }
  };

  /**
   * Removes a purged Dataset from every pending Access Request; one left with nothing ends.
   * Decided ones stay as history, as do the other kinds: the Dataset's record survives a Purge
   * (docs/adr/0082, 0087).
   *
   * Call it before the Entitlements are stripped, in the same transaction, as with
   * InviteService.dropFromPendingInvites: locking the requests waits for an approval under way,
   * whose grant is then there for the strip to remove, and an approval that comes after finds
   * nothing pending.
   */
  dropDataset = async (requestData: RequestData, datasetId: string): Promise<void> => {
    const manager = requestData.entityManager;
    const pending: { request_id: string }[] = await manager.query(
      `SELECT DISTINCT request_id FROM user_request_items WHERE dataset_id = $1 AND status = 'pending'`,
      [datasetId],
    );
    if (pending.length === 0) {
      return;
    }
    const ids = pending.map(row => row.request_id);
    await manager.query(`SELECT id FROM user_requests WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [ids]);
    await manager.query(`DELETE FROM user_request_items WHERE dataset_id = $1 AND status = 'pending'`, [datasetId]);
    await manager.query(
      `DELETE FROM user_requests request
       WHERE request.id = ANY($1::uuid[])
         AND NOT EXISTS (SELECT 1 FROM user_request_items item WHERE item.request_id = request.id)`,
      [ids],
    );
    await this.settleAccessStatus(requestData, ids);
  };

  /** Locks the request row, so decisions, closing and withdrawing on one request run one at a time. */
  private lockRequest = async (requestData: RequestData, id: string): Promise<UserRequestEntity> => {
    const [request]: UserRequestEntity[] = await requestData.entityManager.query(`SELECT * FROM user_requests WHERE id = $1 FOR UPDATE`, [
      id,
    ]);
    if (!request) {
      throw notFound();
    }
    return request;
  };

  /** An Access Request's status from its items. Run with the request row locked (docs/adr/0087). */
  private settleAccessStatus = async (requestData: RequestData, ids: string[]): Promise<void> => {
    await requestData.entityManager.query(
      `UPDATE user_requests r SET updated_at = now(), status = CASE
        WHEN EXISTS (SELECT 1 FROM user_request_items i WHERE i.request_id = r.id AND i.status = 'pending') THEN 'pending'
        WHEN EXISTS (SELECT 1 FROM user_request_items i WHERE i.request_id = r.id)
          AND NOT EXISTS (SELECT 1 FROM user_request_items i WHERE i.request_id = r.id AND i.status <> 'withdrawn') THEN 'withdrawn'
        ELSE 'finished' END
       WHERE r.id = ANY($1::uuid[]) AND r.kind = 'access'`,
      [ids],
    );
  };

  private assertKindTaken = async (requestData: RequestData, kind: OtherKind): Promise<void> => {
    const theme = await requestData.entityManager.getRepository(JsonStorage).findOneBy({ id: THEME_CONFIG_ID });
    const switches = (theme?.data as { userRequests?: Record<string, unknown> } | undefined)?.userRequests;
    if (switches?.[KIND_SWITCHES[kind]] !== true) {
      throw invalid(`This service doesn't take ${KIND_NAMES[kind]}`);
    }
  };

  /** Counts withdrawn requests too, so withdrawing one doesn't make room for another, which may email the admins again. */
  private assertBelowDailyLimit = async (requestData: RequestData, subject: string): Promise<void> => {
    const manager = requestData.entityManager;
    // So two requests sent at once can't both pass this count, nor assertBelowCap's
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`user-requests:${subject}`]);
    const [row]: { sent: number }[] = await manager.query(
      `SELECT count(*)::int AS sent FROM user_requests WHERE requested_by = $1 AND created_at > now() - interval '24 hours'`,
      [subject],
    );
    if (row!.sent >= USER_REQUEST_MAX_PER_DAY) {
      throw new ErrorResponse(
        `You already sent ${USER_REQUEST_MAX_PER_DAY} requests in the last 24 hours: try again later`,
        StatusCodes.TOO_MANY_REQUESTS,
      );
    }
  };

  /** Call it after assertBelowDailyLimit, which takes the lock. */
  private assertBelowCap = async (requestData: RequestData, subject: string, kind: OtherKind): Promise<void> => {
    const [row]: { pending: number }[] = await requestData.entityManager.query(
      `SELECT count(*)::int AS pending FROM user_requests WHERE requested_by = $1 AND kind = $2 AND status = 'pending'`,
      [subject, kind],
    );
    if (row!.pending >= USER_REQUEST_MAX_PENDING) {
      throw new ErrorResponse(
        `You already have ${USER_REQUEST_MAX_PENDING} pending ${KIND_NAMES[kind]}: wait for an answer, or withdraw one`,
        StatusCodes.TOO_MANY_REQUESTS,
      );
    }
  };

  private capabilitiesOf = (body: UserRequestCreateBody): Capability[] | null => {
    if (body.kind !== 'access') {
      if (body.capabilities !== undefined) {
        throw invalid('Only an access request asks for capabilities');
      }
      return null;
    }
    const capabilities = sortedUnique(body.capabilities ?? []);
    if (capabilities.length === 0 || !capabilities.every(c => ACCESS_REQUEST_CAPABILITIES.includes(c))) {
      throw invalid(`An access request asks for ${ACCESS_REQUEST_CAPABILITIES.join(' or ')}`);
    }
    return capabilities;
  };

  /**
   * What only a request for more data carries: what it asks for, the place it names and, if given,
   * the Filters its map showed.
   */
  private moreDataOf = async (
    requestData: RequestData,
    body: UserRequestCreateBody,
  ): Promise<{
    requested_data: string | null;
    location_name: string | null;
    filter_id: string | null;
    coverage_filter_id: string | null;
  }> => {
    if (body.kind !== 'more_data') {
      if ([body.requested_data, body.location_name, body.filter_id, body.coverage_filter_id].some(field => field !== undefined)) {
        throw invalid('Only a request for more data names requested data, a place or a Filter');
      }
      return { requested_data: null, location_name: null, filter_id: null, coverage_filter_id: null };
    }
    const requested_data = textOf(body.requested_data, 'requested_data', true);
    const location_name = textOf(body.location_name, 'location_name', true);
    const filter_id = body.filter_id ?? null;
    const coverage_filter_id = body.coverage_filter_id ?? null;
    if (coverage_filter_id && !filter_id) {
      throw invalid('coverage_filter_id comes only with filter_id');
    }
    for (const id of [filter_id, coverage_filter_id]) {
      if (id) {
        await this.assertFilterExists(requestData, id);
      }
    }
    return { requested_data, location_name, filter_id, coverage_filter_id };
  };

  /** Whoever owns it: anyone with a Filter's id can read it (docs/adr/0085). */
  private assertFilterExists = async (requestData: RequestData, id: string): Promise<void> => {
    const found: unknown[] = await requestData.entityManager.query(`SELECT 1 FROM data_filters WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (found.length === 0) {
      throw new ErrorResponse(`Filter ${id} not found`, StatusCodes.NOT_FOUND);
    }
  };

  /** The Datasets the request names, each once, checked against what its kind allows. */
  private datasetsOf = async (
    requestData: RequestData,
    { kind, datasets: named = [] }: UserRequestCreateBody,
    capabilities: Capability[] | null,
  ): Promise<DatasetRow[]> => {
    if (kind === 'suggestion' && named.length > 0) {
      throw invalid('A suggestion names no Datasets');
    }
    if ((kind === 'access' || kind === 'wrong_data') && named.length === 0) {
      throw invalid(`${kind === 'access' ? 'An access request' : 'A wrong data report'} names at least one Dataset`);
    }
    const byName = await this.findDatasets(requestData, named);
    // What lets the requester read a Dataset they name. A wrong data report also takes `download`
    // alone, so someone approved only for that can report what they exported
    const reading = kind === 'wrong_data' ? [Capability.PREVIEW, Capability.DOWNLOAD] : [Capability.PREVIEW];
    const datasets = new Map<string, DatasetRow>();
    for (const name of named) {
      const dataset = byName.get(name);
      if (!dataset) {
        // As getEntity words it, so an unpublished Dataset reads exactly as an unknown one (docs/adr/0057)
        throw new ErrorResponse(`Resource '${name}' not found`, StatusCodes.NOT_FOUND);
      }
      const held = datasetCapabilities(requestData, dataset);
      if (kind === 'access') {
        if (dataset.visibility === 'public') {
          throw invalid(`'${dataset.name}' is public and needs no access`);
        }
        // Only new requests: pending ones stay decidable when it's turned off
        if (!dataset.allow_access_requests) {
          throw invalid(`'${dataset.name}' doesn't take access requests`);
        }
        if (capabilities!.every(capability => held.includes(capability))) {
          throw invalid(`You already have that access to '${dataset.name}'`);
        }
      } else if (!held.some(capability => reading.includes(capability))) {
        throw new ErrorResponse(`You can't read '${dataset.name}'`, StatusCodes.FORBIDDEN);
      }
      datasets.set(dataset.id, dataset);
    }
    return [...datasets.values()];
  };

  /** Each named slug that names a Dataset existing for the caller, with any old slug resolved (docs/adr/0057, 0071). */
  private findDatasets = async (requestData: RequestData, slugs: string[]): Promise<Map<string, DatasetRow>> => {
    if (slugs.length === 0) {
      return new Map();
    }
    const rows: DatasetRow[] = await requestData.entityManager.query(
      `SELECT sh.slug AS named, d.id, d.slug, d.name, d.visibility, d.status, d.allow_access_requests
       FROM slug_history sh
       JOIN datasets d ON d.id = sh.entity_id AND d.deleted_at IS NULL
       WHERE sh.slug = ANY($1::text[])`,
      [slugs],
    );
    return new Map(rows.filter(row => datasetExistsFor(requestData.token, row.status)).map(row => [row.named, row]));
  };

  /**
   * The Dataset's current slug, once it is found still published, private and not archived. FOR
   * SHARE makes an Archive, a visibility change or a status change wait until the approval
   * commits, and one that committed first is seen here: no grant lands on a Dataset already gone
   * or made public. A Purge archives first, so it is refused here too (docs/adr/0082).
   */
  private lockApprovableDataset = async (requestData: RequestData, datasetId: string): Promise<string> => {
    const [dataset]: { slug: string; name: string; visibility: 'public' | 'private'; status: IngestionStatus; deleted_at: Date | null }[] =
      await requestData.entityManager.query(`SELECT slug, name, visibility, status, deleted_at FROM datasets WHERE id = $1 FOR SHARE`, [
        datasetId,
      ]);
    if (!dataset) {
      throw new ErrorResponse('Dataset not found', StatusCodes.NOT_FOUND);
    }
    if (dataset.deleted_at) {
      throw conflict(`'${dataset.name}' is archived: it can only be denied`);
    }
    if (dataset.status !== IngestionStatus.PUBLISHED) {
      throw conflict(`'${dataset.name}' is not published: it can only be denied`);
    }
    if (dataset.visibility === 'public') {
      throw conflict(`'${dataset.name}' is public now and needs no access: it can only be denied`);
    }
    return dataset.slug;
  };

  private assertNonePending = async (requestData: RequestData, subject: string, datasets: DatasetRow[]): Promise<void> => {
    const pending: { request_id: string; dataset_id: string }[] = await requestData.entityManager.query(
      `SELECT request_id, dataset_id FROM user_request_items WHERE requested_by = $1 AND status = 'pending' AND dataset_id = ANY($2::uuid[])`,
      [subject, datasets.map(dataset => dataset.id)],
    );
    const first = pending[0];
    if (first) {
      const name = datasets.find(dataset => dataset.id === first.dataset_id)?.name;
      throw new ErrorResponse(`You already asked for access to '${name}'`, StatusCodes.CONFLICT, { pending_request_id: first.request_id });
    }
  };

  private items = async (requestData: RequestData, requestIds: string[]): Promise<ItemRow[]> =>
    requestData.entityManager.query(
      `SELECT item.*, d.slug AS dataset_slug, d.name AS dataset_name, d.visibility AS dataset_visibility,
         d.status AS dataset_status, d.deleted_at IS NOT NULL AS dataset_archived
       FROM user_request_items item
       JOIN datasets d ON d.id = item.dataset_id
       WHERE item.request_id = ANY($1::uuid[])
       ORDER BY d.name`,
      [requestIds],
    );

  private viewForAdmins = async (requestData: RequestData, id: string): Promise<UserRequestView> => {
    const request = await requestData.entityManager.getRepository(UserRequestEntity).findOneByOrFail({ id });
    return (await this.views(requestData, [request], true))[0]!;
  };

  private views = async (requestData: RequestData, requests: UserRequestEntity[], forAdmins: boolean): Promise<UserRequestView[]> => {
    if (requests.length === 0) {
      return [];
    }
    const items = await this.items(
      requestData,
      requests.map(request => request.id),
    );
    return requests.map(request => ({
      id: request.id,
      kind: request.kind,
      requested_by: request.requested_by,
      capabilities: request.capabilities,
      message: request.message,
      location_name: request.location_name,
      filter_id: request.filter_id,
      coverage_filter_id: request.coverage_filter_id,
      requested_data: request.requested_data,
      requester_name: request.requester_name,
      country: request.country,
      organisation: request.organisation,
      organisation_website: request.organisation_website,
      status: request.status,
      reason: request.reason,
      closed_at: request.closed_at?.toISOString() ?? null,
      ...(forAdmins
        ? {
            closed_by: request.closed_by,
            admin_notes: request.admin_notes,
            admin_notes_updated_by: request.admin_notes_updated_by,
            admin_notes_updated_at: request.admin_notes_updated_at?.toISOString() ?? null,
          }
        : {}),
      created_at: request.created_at.toISOString(),
      items: items
        .filter(item => item.request_id === request.id)
        .map(item => ({
          dataset: {
            slug: item.dataset_slug,
            name: item.dataset_name,
            // What an approval checks, so the queue can show why one would be refused
            ...(forAdmins
              ? {
                  visibility: item.dataset_visibility,
                  published: item.dataset_status === IngestionStatus.PUBLISHED,
                  archived: item.dataset_archived,
                }
              : {}),
          },
          status: item.status,
          granted: item.granted,
          reason: item.reason,
          decided_at: item.decided_at?.toISOString() ?? null,
          ...(forAdmins ? { decided_by: item.decided_by } : {}),
        })),
    }));
  };
}
