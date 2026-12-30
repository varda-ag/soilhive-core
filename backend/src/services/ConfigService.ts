import { AuthModes, Capability, StorageModes } from '../types/enums';
import { JsonStorage } from '../entities/JsonStorage';
import { ErrorResponse } from '../utils/error';
import { In, Repository } from 'typeorm';
import { AuthConfig, OIDCConfig } from '../interfaces/AuthConfig';
import { StatusCodes } from 'http-status-codes';
import { PublicStorageConfig, StorageConfig } from '../interfaces/StorageConfig';
import assert from 'assert';
import { EVERYONE, FRONTEND_LOGO_CONFIG_ID, PLUGIN_CONFIG_ID_PATTERN, RESERVED_CONFIG_IDS } from '../constants/constants';
import { RequestData } from '../interfaces/RequestData';
import { getSubject, isPrivilegedCaller } from '../utils/auth';
import EntitlementService, { configForbidden, hasConfigKind } from './EntitlementService';
import InviteService from './InviteService';
import { ConfigKind, EntitlementScope } from '../types/Entitlements';

// Global Raster Filter sources run to several GB (docs/adr/0067)
const DEFAULT_MAX_UPLOAD_SIZE_MB = 5000;
const DEFAULT_S3_STORAGE_PART_SIZE_MB = 64;
const DEFAULT_S3_STORAGE_QUEUE_SIZE = 4;

const entitlementService = new EntitlementService();

/** The keys of a dashboard value that `GET /configs` returns: what the dashboard list shows (ADR-0079). */
const DASHBOARD_SUMMARY_KEYS = ['name', 'type', 'visibility', 'status', 'soilIndexRunId', 'framework', 'updated_by'];

/** The summary keys for a caller the dashboard dataset check blocks: the run id would open the run's tiles (ADR-0079). */
const BLOCKED_DASHBOARD_SUMMARY_KEYS = DASHBOARD_SUMMARY_KEYS.filter(key => key !== 'soilIndexRunId');

export interface LogoData {
  fileKey: string;
  // Base64-encoded logo bytes. Absent for legacy logos still served from storage (see ADR 0015).
  bytes?: string;
}

export interface SavedConfig {
  data: unknown;
  // ISO 8601, UTC: the last save of the config.
  updated_at: string;
}

/** The `keys` of a dashboard object value; any other value is returned as it is. */
const dashboardSummary = (data: unknown, keys: string[]): unknown => {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return data;
  }
  return Object.fromEntries(keys.filter(key => Object.hasOwn(data, key)).map(key => [key, (data as Record<string, unknown>)[key]]));
};

// The list marks a blocked dashboard, so it can open it to the 403 and not show it as failed, and
// one shared with everyone, which only an admin can remove (ADR-0083).
const dashboardListSummary = (data: unknown, isBlocked: boolean, isSharedWithEveryone: boolean): unknown => {
  const summary = dashboardSummary(data, isBlocked ? BLOCKED_DASHBOARD_SUMMARY_KEYS : DASHBOARD_SUMMARY_KEYS);
  // Not an object value: dashboardSummary returned it unchanged, and so does the list
  if (typeof summary !== 'object' || summary === null || Array.isArray(summary)) {
    return summary;
  }
  return {
    ...summary,
    ...(isBlocked ? { datasets_blocked: true } : {}),
    ...(isSharedWithEveryone ? { shared_with_everyone: true } : {}),
  };
};

export default class ConfigService {
  private readConfigRow = async (repo: Repository<JsonStorage>, id: string): Promise<any> => {
    const row = await repo.findOneBy({ id });
    if (!row) {
      throw new ErrorResponse('Configuration not found', StatusCodes.NOT_FOUND);
    }
    return row.data;
  };

  /**
   * `PUT /configs/{configId}`. A caller who already holds `WRITE` (or is privileged) upserts as
   * before, once the stored value passes the dashboard dataset check (ADR-0079), and gains `WRITE`
   * if that creates a plugin item (ADR 0083). Otherwise, only a fresh `plugin:` id is eligible
   * for first access: a conflict-detecting insert (`ON CONFLICT
   * DO NOTHING`, not `upsert`, which would let a concurrent racer silently overwrite the winner)
   * either claims the id — granting the caller `WRITE` on it in the same transaction — or loses
   * the race/finds it already taken (including soft-deleted, since the row's PK still exists)
   * and 403s without writing anything. See ADR 0037.
   */
  putConfig = async (requestData: RequestData, id: string, data: any): Promise<any> => {
    const repo = requestData.entityManager.getRepository(JsonStorage);

    if (entitlementService.canConfig(requestData, id, Capability.WRITE)) {
      await entitlementService.assertStoredConfigDatasets(requestData, id);
      // A Deleted item counts as new: its grants went with it
      const creates = PLUGIN_CONFIG_ID_PATTERN.test(id) && !(await repo.existsBy({ id }));
      await repo.upsert([{ id, data, deleted_at: null }], ['id']);
      if (creates) {
        await entitlementService.grantSelfConfigWrite(requestData, id);
      }
      return this.readConfigRow(repo, id);
    }

    if (PLUGIN_CONFIG_ID_PATTERN.test(id)) {
      // `id` is a caller-supplied (not DB-generated) primary key, so `insertResult.identifiers`
      // is populated from the values given regardless of whether ON CONFLICT DO NOTHING actually
      // skipped the row — it is not a reliable "did I win the race" signal here. `.returning('id')`
      // is: Postgres only returns rows RETURNING actually inserted, so an empty `raw` means lost.
      const insertResult = await repo
        .createQueryBuilder()
        .insert()
        .into(JsonStorage)
        .values({ id, data, deleted_at: null })
        .orIgnore()
        .returning('id')
        .execute();
      if (insertResult.raw.length > 0) {
        await entitlementService.grantSelfConfigWrite(requestData, id);
        return this.readConfigRow(repo, id);
      }
    }

    throw configForbidden(id, Capability.WRITE);
  };

  // Existence before entitlement: a missing id 404s for every caller, not 403 first. The
  // frontend's notFoundAsNull only maps 404 to a graceful null — a 403 isn't special-cased and
  // gets retried by React Query's default retry, which a fresh, not-yet-created plugin: config
  // (the common case, since nobody holds a grant on it yet) would otherwise hit on every load.
  getConfig = async (requestData: RequestData, id: string): Promise<any> => {
    // Before the read, so the answer doesn't tell whether it was ever saved
    if (RESERVED_CONFIG_IDS.has(id)) {
      throw configForbidden(id, Capability.READ);
    }
    const repo = requestData.entityManager.getRepository(JsonStorage);
    const data = await this.readConfigRow(repo, id);
    entitlementService.assertConfig(requestData, id, Capability.READ);
    await entitlementService.assertConfigDatasets(requestData, id, data);
    return data;
  };

  /**
   * `DELETE /configs/{configId}`: a Leave of a plugin item for a non-privileged caller, a Delete
   * otherwise (docs/adr/0083). Returns whether the item was Deleted; the controller then destroys
   * its attached Data Requests and Soil Index Runs.
   */
  deleteConfig = async (requestData: RequestData, id: string): Promise<boolean> => {
    if (PLUGIN_CONFIG_ID_PATTERN.test(id) && !isPrivilegedCaller(requestData.token)) {
      return this.leaveConfig(requestData, id);
    }
    entitlementService.assertConfig(requestData, id, Capability.WRITE);
    await this.removeConfig(requestData, id);
    return true;
  };

  private leaveConfig = async (requestData: RequestData, id: string): Promise<boolean> => {
    const subject = getSubject(requestData);
    // Leaves of one item wait for each other, so the last of two at once sees nobody left
    await requestData.entityManager.query(`SELECT 1 FROM "jsonstorage" WHERE "id" = $1 FOR UPDATE`, [id]);
    const holders = await entitlementService.configHolders(requestData, id);
    const holdsOwn = holders.includes(subject);
    const others = holders.filter(holder => holder !== subject && holder !== EVERYONE);
    // EVERYONE's grant would keep it in the caller's list, unless this Leave Deletes it
    if (holders.includes(EVERYONE) && (!holdsOwn || others.length > 0)) {
      throw new ErrorResponse(`Config ${id} is shared with everyone, so it can't be left`, StatusCodes.CONFLICT, {
        shared_with_everyone: true,
      });
    }
    if (!holdsOwn) {
      throw configForbidden(id, Capability.READ);
    }
    // Invites first, as in removeConfig
    await new InviteService().dropFromPendingInvites(requestData, EntitlementScope.CONFIGS, id, subject);
    await entitlementService.revokeConfig(requestData, subject, id);
    const left = await entitlementService.configHolders(requestData, id);
    if (left.some(holder => holder !== EVERYONE)) {
      return false;
    }
    await this.removeConfig(requestData, id);
    return true;
  };

  /**
   * Account Deletion's rule for a plugin item that `person` holds a grant on (docs/adr/0097). Deletes
   * the item and its content, unless someone else can read it; EVERYONE counts as someone else.
   * Returns whether it did. The caller then destroys what is attached, as after deleteConfig.
   */
  deleteUnlessShared = async (requestData: RequestData, id: string, person: string[]): Promise<boolean> => {
    // As in leaveConfig, so the last two holders leaving at once can't both keep it
    await requestData.entityManager.query(`SELECT 1 FROM "jsonstorage" WHERE "id" = $1 FOR UPDATE`, [id]);
    const holders = await entitlementService.configHolders(requestData, id);
    if (holders.some(holder => !person.includes(holder))) {
      return false;
    }
    await this.removeConfig(requestData, id);
    await requestData.entityManager.query(`DELETE FROM "jsonstorage" WHERE "id" = $1`, [id]);
    return true;
  };

  // A plugin item's grants go with it, for every subject; a host item keeps them, so deleting and
  // re-saving `theme` doesn't drop EVERYONE's read (ADR 0037).
  private removeConfig = async (requestData: RequestData, id: string): Promise<void> => {
    await requestData.entityManager.getRepository(JsonStorage).softDelete({ id });
    if (PLUGIN_CONFIG_ID_PATTERN.test(id)) {
      // Invites first, so a redeem under way can't grant after the strip (see dropFromPendingInvites)
      await new InviteService().dropFromPendingInvites(requestData, EntitlementScope.CONFIGS, id);
      await entitlementService.deleteEntityEntitlements(requestData, EntitlementScope.CONFIGS, id);
    }
  };

  /**
   * Silently omits ids the caller can't read from the result map — the same precedent
   * `getConfigs` already sets for ids that don't exist at all (see ADR 0037). A `dashboards`
   * Config Kind id returns only its summary keys. For a caller the dashboard dataset check blocks,
   * it leaves out `soilIndexRunId` and adds `datasets_blocked: true` (ADR-0079). One EVERYONE holds
   * a grant on gets `shared_with_everyone: true` (ADR-0083).
   */
  getConfigs = async (requestData: RequestData, ids: string[]): Promise<Record<string, SavedConfig>> => {
    const repo = requestData.entityManager.getRepository(JsonStorage);
    const rows = await repo.find({ where: { id: In(ids) } });
    const readableRows = rows.filter(row => entitlementService.canConfig(requestData, row.id, Capability.READ));
    const denials = await entitlementService.configDatasetsDenials(requestData, readableRows);
    const shared = readableRows.some(row => hasConfigKind(row.id, ConfigKind.DASHBOARDS))
      ? await entitlementService.configsSharedWithEveryone(requestData)
      : new Set<string>();
    return Object.fromEntries(
      readableRows.map(r => {
        const data = hasConfigKind(r.id, ConfigKind.DASHBOARDS)
          ? dashboardListSummary(r.data, denials.has(r.id), shared.has(r.id))
          : r.data;
        return [r.id, { data, updated_at: r.updated_at!.toISOString() }];
      }),
    );
  };

  // Export keeps the bare `{ [id]: data }` shape, so exported files still import (ADR 0063).
  // The email settings are kept in: only a super-admin exports, so a backup is complete. PUT /email-settings restores them.
  exportConfigs = async (repo: Repository<JsonStorage>): Promise<any> => {
    const rows = await repo.find();
    return Object.fromEntries(rows.map(r => [r.id, r.data]));
  };

  async getLogoData(repo: Repository<JsonStorage>): Promise<LogoData | undefined> {
    const row = await repo.findOneBy({ id: FRONTEND_LOGO_CONFIG_ID });
    if (!row) {
      return undefined;
    }
    return row.data as LogoData;
  }

  setLogo = async (repo: Repository<JsonStorage>, data: LogoData): Promise<void> => {
    await repo.upsert([{ id: FRONTEND_LOGO_CONFIG_ID, data, deleted_at: null }], ['id']);
  };

  deleteLogo = async (repo: Repository<JsonStorage>): Promise<void> => {
    await repo.softDelete({ id: FRONTEND_LOGO_CONFIG_ID });
  };

  static getAuthConfig = (): AuthConfig => {
    const passwordConfigured = !!(
      process.env.SUPER_ADMIN_PASSWORD_HASH &&
      process.env.DATA_ADMIN_PASSWORD_HASH &&
      process.env.SELF_SIGNING_SECRET
    );
    const oidcConfigured = !!(
      process.env.OIDC_JWKS_URL && // This value will not be part of the output to avoid leaking sensitive information, but it's required to validate tokens
      process.env.OIDC_AUTHORITY &&
      process.env.OIDC_CLIENT_ID &&
      process.env.OIDC_REDIRECT_URI &&
      process.env.OIDC_POST_LOGOUT_REDIRECT_URI &&
      process.env.OIDC_SILENT_REDIRECT_URI &&
      process.env.OIDC_SCOPE
    );

    if (!passwordConfigured && !oidcConfigured) {
      return { authMode: AuthModes.NONE };
    }

    if (passwordConfigured && !oidcConfigured) {
      return { authMode: AuthModes.PASSWORD };
    }

    const oidcConfig: OIDCConfig = {
      authority: process.env.OIDC_AUTHORITY!,
      clientId: process.env.OIDC_CLIENT_ID!,
      redirectUri: process.env.OIDC_REDIRECT_URI!,
      postLogoutRedirectUri: process.env.OIDC_POST_LOGOUT_REDIRECT_URI!,
      silentRedirectUri: process.env.OIDC_SILENT_REDIRECT_URI!,
      scope: process.env.OIDC_SCOPE!,
    };

    return {
      authMode: AuthModes.OIDC,
      oidcConfig,
    };
  };

  static getStorageConfig = (): StorageConfig => {
    const storageMode = process.env.STORAGE_MODE || StorageModes.LOCAL;
    switch (storageMode) {
      case StorageModes.LOCAL:
        return {
          storageMode,
          config: {
            rootFolder: process.env.LOCAL_STORAGE_ROOT_FOLDER || '/tmp/soilhive-storage',
          },
        };
      case StorageModes.S3: {
        for (const name of ['S3_STORAGE_REGION', 'S3_STORAGE_BUCKET', 'S3_STORAGE_ROOT_FOLDER']) {
          assert(process.env[name], `Environment variable ${name} must be set for S3 storage mode`);
        }
        const parsedPartSizeMB = Number(process.env.S3_STORAGE_PART_SIZE_MB);
        const uploadPartSizeMB =
          Number.isFinite(parsedPartSizeMB) && parsedPartSizeMB >= 5 ? parsedPartSizeMB : DEFAULT_S3_STORAGE_PART_SIZE_MB;
        const parsedQueueSize = Number(process.env.S3_STORAGE_QUEUE_SIZE);
        const uploadQueueSize = Number.isFinite(parsedQueueSize) && parsedQueueSize > 0 ? parsedQueueSize : DEFAULT_S3_STORAGE_QUEUE_SIZE;
        return {
          storageMode,
          config: {
            region: process.env.S3_STORAGE_REGION!,
            bucketName: process.env.S3_STORAGE_BUCKET!,
            rootFolder: process.env.S3_STORAGE_ROOT_FOLDER!,
            ...(process.env.S3_STORAGE_ENDPOINT ? { endpoint: process.env.S3_STORAGE_ENDPOINT } : {}),
            ...(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
              ? { credentials: { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY } }
              : {}),
            uploadPartSizeBytes: uploadPartSizeMB * 1024 * 1024,
            uploadQueueSize,
          },
        };
      }
      default:
        throw new Error(`Unsupported storage mode: ${storageMode}`);
    }
  };

  static getMaxUploadSizeBytes = (): number => {
    const parsed = Number(process.env.MAX_UPLOAD_SIZE_MB);
    const maxUploadSizeMB = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_UPLOAD_SIZE_MB;
    return maxUploadSizeMB * 1024 * 1024;
  };

  static getPublicStorageConfig = (): PublicStorageConfig => {
    const { storageMode } = ConfigService.getStorageConfig();
    return {
      storageMode,
      maxUploadSizeMB: ConfigService.getMaxUploadSizeBytes() / (1024 * 1024),
    };
  };
}
