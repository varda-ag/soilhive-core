import { StatusCodes } from 'http-status-codes';
import type { EntityManager } from 'typeorm';
import { EVERYONE } from '../constants/constants';
import { RequestData } from '../interfaces/RequestData';
import { EntitlementScope, type CapabilityGrants } from '../types/Entitlements';
import { Capability } from '../types/enums';
import { isPrivilegedCaller, subjectOf } from '../utils/auth';
import { getDataSource } from '../utils/data-source';
import { ErrorResponse } from '../utils/error';
import EntitlementService from './EntitlementService';

const entitlementService = new EntitlementService();

export interface PluginAccess {
  allowed: boolean;
  restricted: boolean;
}

export interface PluginAccessList {
  restricted: boolean;
  emails: string[];
}

const privilegedOnly = (requestData: RequestData): void => {
  if (!isPrivilegedCaller(requestData.token)) {
    throw new ErrorResponse("Only an admin manages a plugin's access", StatusCodes.FORBIDDEN);
  }
};

const toList = (grants: CapabilityGrants): PluginAccessList => ({
  restricted: Object.keys(grants).length > 0,
  emails: Object.keys(grants)
    .filter(subject => subject !== EVERYONE)
    .sort(),
});

/**
 * Restricted Plugins (docs/adr/0092). A Plugin is Restricted while any row holds its pluginId under
 * `plugins`. EVERYONE holds `[]` as the marker, so an empty list stays Restricted, and each listed
 * Subject holds `read`. Privileged callers get no bypass. The marker shares EVERYONE's row with other
 * grants, so it relies on every writer of that row changing only its own key (see
 * `EntitlementService.setEntityEntitlements`).
 */
export default class PluginAccessService {
  /** `GET /plugins/{pluginId}/access`. A Plugin token may ask only about its own Plugin. */
  getAccess = async (requestData: RequestData, pluginId: string): Promise<PluginAccess> => {
    const tokenPluginId = requestData.token?.pluginId;
    if (tokenPluginId && tokenPluginId !== pluginId) {
      throw new ErrorResponse("A Plugin token can only ask about its own plugin's access", StatusCodes.FORBIDDEN);
    }
    return this.accessOf(requestData, pluginId);
  };

  /** Refuses a caller the Plugin does not admit, before a Plugin token is issued to them. */
  assertAllowed = async (requestData: RequestData, pluginId: string): Promise<void> => {
    const { allowed } = await this.accessOf(requestData, pluginId);
    if (!allowed) {
      throw new ErrorResponse("You are not on this plugin's access list", StatusCodes.FORBIDDEN);
    }
  };

  /** `GET /plugins/{pluginId}/entitlements`. */
  getList = async (requestData: RequestData, pluginId: string): Promise<PluginAccessList> => {
    privilegedOnly(requestData);
    return toList(await entitlementService.getEntityEntitlements(requestData, EntitlementScope.PLUGINS, pluginId));
  };

  /** `PUT /plugins/{pluginId}/entitlements`: replaces the list. Opening removes every grant on the Plugin. */
  setList = async (requestData: RequestData, pluginId: string, body: PluginAccessList): Promise<PluginAccessList> => {
    privilegedOnly(requestData);
    if (!body.restricted) {
      if (body.emails.length > 0) {
        throw new ErrorResponse('An open plugin has no access list', StatusCodes.BAD_REQUEST);
      }
      await entitlementService.deleteEntityEntitlements(requestData, EntitlementScope.PLUGINS, pluginId);
      return { restricted: false, emails: [] };
    }
    // The OpenAPI spec checks each email's format, so none can be EVERYONE
    const grants: CapabilityGrants = Object.fromEntries(body.emails.map(email => [email, [Capability.READ]]));
    grants[EVERYONE] = [];
    return toList(await entitlementService.setEntityEntitlements(requestData, EntitlementScope.PLUGINS, pluginId, grants));
  };

  private accessOf = async (requestData: RequestData, pluginId: string): Promise<PluginAccess> => {
    // The token mint runs outside the transaction middleware and has no entityManager, so use the pool
    const requestManager: EntityManager | undefined = requestData.entityManager;
    const manager = requestManager ?? (await getDataSource()).manager;
    const subject = subjectOf(requestData);
    const [row]: { restricted: boolean; held: boolean }[] = await manager.query(
      `SELECT
        EXISTS (SELECT 1 FROM "entitlements" WHERE "data"->'plugins' ? $1::text AND "deleted_at" IS NULL) AS "restricted",
        EXISTS (
          SELECT 1 FROM "entitlements"
          WHERE "id" = ANY($2::text[]) AND (("data"->'plugins')->$1::text) ? 'read' AND "deleted_at" IS NULL
        ) AS "held"`,
      [pluginId, subject ? [EVERYONE, subject] : [EVERYONE]],
    );
    const restricted = Boolean(row?.restricted);
    return { restricted, allowed: !restricted || Boolean(row?.held) };
  };
}
