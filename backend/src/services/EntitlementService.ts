import { createHash } from 'node:crypto';
import { StatusCodes } from 'http-status-codes';
import { LRUCache } from 'lru-cache';
import { In } from 'typeorm';
import { EVERYONE, PLUGIN_CONFIG_ID_PATTERN, RESERVED_CONFIG_IDS } from '../constants/constants';
import { EntitlementsEntity } from '../entities/Entitlements';
import { RequestData } from '../interfaces/RequestData';
import { ConfigKind, EntitlementScope, type Entitlements, type CapabilityGrants, type RequestScope } from '../types/Entitlements';
import { Capability } from '../types/enums';
import { isCacheBypassed } from '../utils/cache-bypass';
import { ErrorResponse, getErrorMessage } from '../utils/error';
import { log } from '../utils/logger';
import { existingDatasets, existingDatasetsByName, getEntitySlugs } from '../utils/slugs';
import { datasetCapabilities, getSubject, isPrivilegedCaller, normalizeSubject, subjectOf } from '../utils/auth';
import { getEntitlementsCacheTtlMs } from '../utils/utils';
import { JsonStorage } from '../entities/JsonStorage';

/**
 * An empty grants map. Null-prototype because a key can legitimately be "__proto__": on a plain
 * `{}` it reads back Object.prototype, and assigning it repoints the prototype instead of storing.
 */
const grantsMap = (): CapabilityGrants => Object.create(null);

const emptyEntitlements = (): Entitlements => ({ datasets: grantsMap(), configs: grantsMap() });

/**
 * A copy of `entitlements` that is safe to mutate: each scope and each capability list is new.
 * Not `structuredClone` or a spread into `{}`: both drop the null prototype (see grantsMap).
 */
const copyEntitlements = (entitlements: Entitlements): Entitlements => {
  const copy: Entitlements = {};
  for (const [scope, grants = {}] of Object.entries(entitlements)) {
    const scoped = grantsMap();
    for (const [key, capabilities] of Object.entries(grants)) {
      scoped[key] = [...capabilities];
    }
    copy[scope as EntitlementScope] = scoped;
  }
  return copy;
};

/**
 * The external endpoint's reply per token, keyed by the token's sha256 (see ADR-0062). Per process
 * and module-level, so every `EntitlementService` instance shares it. A valid reply stays for the
 * whole TTL: a change made by the external provider shows only after the entry expires. Values are
 * never handed out directly, only through `copyEntitlements`.
 */
const entitlementsCache = new LRUCache<string, Entitlements>({ max: 1000 });

/** Fetches still running, per token hash, so parallel requests with one token share a single call. */
const inFlightEntitlements = new Map<string, Promise<Entitlements | undefined>>();

/** Test hook: drop all cached replies and forget the calls still running. */
export const resetEntitlementsCache = (): void => {
  entitlementsCache.clear();
  inFlightEntitlements.clear();
};

/** Whether `scope` is a Config Kind (a filtered view over `configs`, see `selectByScope`) rather than a storage namespace. */
const isConfigKind = (scope: RequestScope): scope is ConfigKind => Object.values<string>(ConfigKind).includes(scope);

/** Whether a config id, after any Plugin Namespace, is `${kind}:` plus a non-empty id. */
export const hasConfigKind = (key: string, kind: ConfigKind): boolean => {
  const prefix = `${kind}:`;
  const id = PLUGIN_CONFIG_ID_PATTERN.exec(key)?.[2] ?? key;
  return id.length > prefix.length && id.startsWith(prefix);
};

/** What blocks a dashboard for a caller: the 403 extension members of the dashboard dataset check (ADR-0079). */
type DashboardDatasetsDenial = { datasets: string[]; has_unavailable_datasets: boolean };

/** The string entries of a dashboard's top-level `datasets` array. The value is untrusted JSON. */
const dashboardDatasetSlugs = (data: unknown): string[] => {
  const datasets = (data as { datasets?: unknown } | null)?.datasets;
  return Array.isArray(datasets) ? datasets.filter((slug): slug is string => typeof slug === 'string') : [];
};

/** De-duplicated, sorted union of two capability lists. */
const mergeCapabilities = (existing: Capability[] | undefined, incoming: Capability[]): Capability[] =>
  Array.from(new Set([...(existing ?? []), ...incoming])).sort();

/** Grants keyed by Subject with each key normalized; two keys that normalize alike are merged (docs/adr/0085). */
const normalizeSubjectKeys = (grants: CapabilityGrants): CapabilityGrants => {
  const normalized = grantsMap();
  for (const [subject, capabilities] of Object.entries(grants)) {
    const key = normalizeSubject(subject);
    normalized[key] = key in normalized ? mergeCapabilities(normalized[key], capabilities) : capabilities;
  }
  return normalized;
};

/** One entry of the external provider's reply: a plain object whose own values are all capability lists. */
const isEntitlementsEntry = (entry: unknown): entry is CapabilityGrants =>
  typeof entry === 'object' &&
  entry !== null &&
  !Array.isArray(entry) &&
  Object.values(entry as Record<string, unknown>).every(value => Array.isArray(value));

/** What an unexpected reply is, with none of its content: it is about one person, and may name them. */
const replyShape = (body: unknown): string => {
  if (Array.isArray(body)) {
    return `array whose entry ${body.findIndex(entry => !isEntitlementsEntry(entry))} is not a map of capability lists`;
  }
  return body === null ? 'null' : typeof body;
};

/**
 * External entitlement providers are expected to reply with an array of `{slug: capabilities}`
 * entries — one per grant — not a single flat object, for example:
 *
 * ```json
 * [
 *   { "dataset-1": ["preview", "download"] },
 *   { "dataset-2": ["preview"] }
 * ]
 * ```
 *
 * Adapts that agreed shape into the flat, scoped map used everywhere else (in the example above:
 * `{ "dataset-1": ["preview", "download"], "dataset-2": ["preview"] }`). Anything that doesn't
 * match it is untrusted: log its shape and discard the whole reply, the same "degrade to local-only"
 * behavior already used for a failed fetch, rather than guessing at a shape nobody has agreed to.
 * Returns `undefined` for a discarded reply, so it is not cached as if it were a valid empty one.
 */
const parseExternalEntitlements = (body: unknown): CapabilityGrants | undefined => {
  if (!Array.isArray(body) || !body.every(isEntitlementsEntry)) {
    log.error('External entitlements endpoint replied in an unexpected shape, discarding its response', { shape: replyShape(body) });
    return undefined;
  }
  return Object.assign(grantsMap(), ...body);
};

/** The config gates' one rule: `write` implies `read`. */
const grantsConfig = (capabilities: Capability[] | undefined, capability: Capability.READ | Capability.WRITE): boolean =>
  capability === Capability.WRITE
    ? (capabilities?.includes(Capability.WRITE) ?? false)
    : Boolean(capabilities?.some(granted => granted === Capability.READ || granted === Capability.WRITE));

/** The config gates' 403. */
export const configForbidden = (key: string, capability: Capability.READ | Capability.WRITE): ErrorResponse =>
  new ErrorResponse(
    RESERVED_CONFIG_IDS.has(key)
      ? `Config ${key} has endpoints of its own, and can't be reached through /configs`
      : `User does not have ${capability} entitlement for config ${key}`,
    StatusCodes.FORBIDDEN,
  );

export default class EntitlementService {
  private entitiesToEntitlements = (entities: EntitlementsEntity[], scope: EntitlementScope, slugs: string[]): CapabilityGrants => {
    return entities.reduce((acc, { id, data }) => {
      const scopedData = data[scope] ?? {};
      const key = slugs.find(k => k in scopedData);
      const capabilities = key === undefined ? undefined : scopedData[key];
      if (!Array.isArray(capabilities)) {
        log.warn(`Skipping malformed entitlement grant for ${scope}.${key}: not an array`);
        return acc;
      }
      acc[id] = capabilities;
      return acc;
    }, grantsMap());
  };

  /**
   * All the keys a grant on this entity may be stored under. A Dataset grant is written under
   * whatever slug was current at the time, so that is every slug the Dataset has held; reads and
   * deletes must resolve it alike (see ADR 0027). A config id is its own only key: resolving it
   * through slug history would alias it to every slug an unrelated entity has held.
   */
  resolveSlugs = async (requestData: RequestData, scope: EntitlementScope, slug: string): Promise<string[]> => {
    if (scope !== EntitlementScope.DATASETS) {
      return [slug];
    }
    const slugs = await getEntitySlugs(requestData, slug);
    // A key with no entity behind it (e.g. "spatial_filter") is its own only key too
    return slugs.length > 0 ? slugs : [slug];
  };

  getEntityEntitlements = async (requestData: RequestData, scope: EntitlementScope, slug: string): Promise<CapabilityGrants> => {
    // 1. Get all slugs related to the same entity (this handles slug history)
    const slugs = await this.resolveSlugs(requestData, scope, slug);
    // 2. Get all entitlements that match any of the slugs, within this scope's own sub-object
    const repo = requestData.entityManager.getRepository(EntitlementsEntity);
    const entities = await repo.createQueryBuilder('ent').where('ent.data->:scope ?| array[:...slugs]', { scope, slugs }).getMany();
    return this.entitiesToEntitlements(entities, scope, slugs);
  };

  /**
   * Replaces every grant on this entity with `grants`. Writes only `data.{scope}.{slug}` on each
   * Subject's row, in one `INSERT ... ON CONFLICT DO UPDATE`, never the whole `data`: not `findBy`
   * + `save`. A row also holds the Subject's other grants, which other transactions change at the
   * same time (a purge strips a Dataset, an Invite is redeemed, a Restricted Plugin's marker sits on
   * EVERYONE, docs/adr/0092). A read-modify-write would save back the copy it read and undo them.
   */
  setEntityEntitlements = async (
    requestData: RequestData,
    scope: EntitlementScope,
    slug: string,
    grants: CapabilityGrants,
  ): Promise<CapabilityGrants> => {
    const entitlements = normalizeSubjectKeys(grants);
    // 1. Remove all entitlements
    await this.deleteEntityEntitlements(requestData, scope, slug);
    if (Object.keys(entitlements).length === 0) {
      return {};
    }
    // 2. Write each Subject's grant. A new row starts with the empty scopes, as a new Subject's always has.
    // Normalized keys are unique, so no row is proposed twice.
    await requestData.entityManager.query(
      `
      INSERT INTO "entitlements" ("id", "data")
      SELECT grant_row.subject, $1::jsonb || jsonb_build_object($2::text, jsonb_build_object($3::text, grant_row.capabilities))
      FROM jsonb_each($4::jsonb) AS grant_row(subject, capabilities)
      ON CONFLICT ("id") DO UPDATE SET
        "data" = jsonb_set(
          "entitlements"."data",
          array[$2::text],
          COALESCE("entitlements"."data"->$2::text, '{}'::jsonb) || jsonb_build_object($3::text, EXCLUDED."data"->$2::text->$3::text)
        ),
        "updated_at" = now()
      `,
      [JSON.stringify(emptyEntitlements()), scope, slug, JSON.stringify(entitlements)],
    );
    return entitlements;
  };

  /**
   * Strips every key this entity's entitlements may be stored under, across all subjects, within
   * this scope's own sub-object only. Rows left with an empty scope (or an empty `data` overall)
   * are kept: the row is a subject record rather than an entitlement, and the subject is retained
   * throughout the schema anyway (`created_by`).
   */
  deleteEntityEntitlements = async (requestData: RequestData, scope: EntitlementScope, slug: string): Promise<void> => {
    const slugs = await this.resolveSlugs(requestData, scope, slug);
    const repo = requestData.entityManager.getRepository(EntitlementsEntity);
    await repo
      .createQueryBuilder('ent')
      .update(EntitlementsEntity)
      .set({
        // Rewrite only the scope's own sub-object, with the listed slugs stripped from it —
        // `jsonb - text[]` drops every listed key in one pass.
        data: () => `jsonb_set(data, array[:scope]::text[], COALESCE(data->:scope, '{}'::jsonb) - array[:...slugs]::text[])`,
      })
      // Without this predicate the update rewrites and row-locks the whole table, which a
      // caller running inside a long transaction (the purge) would hold for its duration.
      // Matches the scope's own GIN index (idx_entitlements_data_datasets_gin /
      // idx_entitlements_data_configs_gin / idx_entitlements_data_plugins_gin). Unaliased: an UPDATE emits no table alias, so
      // `ent.` would not resolve here.
      .where('data->:scope ?| array[:...slugs]')
      .setParameters({ scope, slugs })
      .execute();
  };

  /**
   * Slices merged `entitlements` down to what a `GET /entitlements?scope=` caller asked for.
   * `DATASETS`/`CONFIGS` pass through unfiltered. A Config Kind keeps the `configs` keys whose id,
   * after any Plugin Namespace, is `${kind}:` plus a non-empty id; full keys are returned.
   */
  selectByScope = (entitlements: Entitlements, scope: RequestScope): CapabilityGrants => {
    if (!isConfigKind(scope)) {
      return entitlements[scope] ?? {};
    }
    const configs = entitlements.configs ?? {};
    return Object.fromEntries(Object.entries(configs).filter(([key]) => hasConfigKind(key, scope)));
  };

  /**
   * `GET /entitlements?scope=`: the grants held, sliced to `scope`. A Privileged caller also gets
   * READ and WRITE on every (non-deleted) config row for a config scope (`configs` or a Config Kind): it
   * bypasses the config gates (`canConfig`) but holds no grants, so its grants alone would list
   * nothing. Not part of `getUserEntitlements`, which also fills `requestData.entitlements` on every
   * request, where no gate would read the result.
   */
  getVisibleEntitlements = async (requestData: RequestData, scope: RequestScope): Promise<CapabilityGrants> => {
    const grants = await this.getUserEntitlements(requestData, getSubject(requestData));
    const isConfigScope = scope === EntitlementScope.CONFIGS || isConfigKind(scope);
    const entitlements =
      isConfigScope && isPrivilegedCaller(requestData.token) ? await this.addReadWriteOnEveryConfig(requestData, grants) : grants;
    const visible = this.selectByScope(entitlements, scope);
    // Config scopes only: a Dataset may have the same name as a reserved id
    if (isConfigScope) {
      RESERVED_CONFIG_IDS.forEach(id => delete visible[id]);
    }
    return visible;
  };

  private addReadWriteOnEveryConfig = async (requestData: RequestData, entitlements: Entitlements): Promise<Entitlements> => {
    const rows = await requestData.entityManager.getRepository(JsonStorage).find({ select: { id: true } });
    const configs: CapabilityGrants = Object.assign(grantsMap(), entitlements.configs);
    for (const { id } of rows) {
      configs[id] = mergeCapabilities(configs[id], [Capability.READ, Capability.WRITE]);
    }
    return { ...entitlements, configs };
  };

  async getUserEntitlements(requestData: RequestData, id?: string): Promise<Entitlements> {
    // Local DB entitlements are added on top of external entitlements
    const externalEntitlements = await this.callEntitlementsEndpoint(requestData);
    const repo = requestData.entityManager.getRepository(EntitlementsEntity);
    const rows = await repo.find({ where: { id: In([EVERYONE, id]) } });
    // Seeded fresh, not with the external result: the merge never writes into an object it was given.
    const merged = emptyEntitlements();
    for (const data of [externalEntitlements, ...rows.map(row => row.data)]) {
      // Plugin grants stay out of the request's Entitlements: PluginAccessService reads them one Plugin at a time
      for (const scope of [EntitlementScope.DATASETS, EntitlementScope.CONFIGS]) {
        const target = (merged[scope] ??= grantsMap());
        const scopedData = data[scope] ?? {};
        for (const key in scopedData) {
          const capabilities = scopedData[key]!;
          if (!Array.isArray(capabilities)) {
            log.warn(`Skipping malformed entitlement grant for ${scope}.${key}: not an array`);
            continue;
          }
          target[key] = mergeCapabilities(target[key], capabilities);
        }
      }
    }

    // Only Dataset keys are slugs; config keys are freeform ids and pass through (see resolveSlugs).
    return {
      datasets: await this.expandAcrossSlugHistory(requestData, merged.datasets ?? {}),
      configs: merged.configs ?? {},
    };
  }

  /**
   * `entitlements` is keyed by slug, and some keys may be historical — a grant is written under
   * whatever slug is current at the time (see `setEntityEntitlements`) and is never rewritten on
   * a later rename. A caller should be able to look up an entity's entitlement by *any* slug it
   * has ever had, old or current, and get the same value. This expands the merged map so every
   * slug in an entity's history carries the same, merged capability list — cost scales with
   * grants held, not with whatever listing a caller later checks them against.
   *
   * Not scoped to Dataset: any entity type can hold entitlements, and slug_history's rename
   * trigger already covers several (datasets, soil_properties, procedures, licenses, ...).
   *
   * A key matching no entity at all (e.g. `spatial_filter`) is left exactly as given.
   */
  private expandAcrossSlugHistory = async (requestData: RequestData, entitlements: CapabilityGrants): Promise<CapabilityGrants> => {
    const slugs = Object.keys(entitlements);
    if (slugs.length === 0) {
      return entitlements;
    }

    // For each input slug that matches a known entity, this returns one row per slug that
    // entity has ever had (including the input slug itself). No "latest row only" restriction:
    // we want the full set of related slugs, not just the current one.
    const rows: { input_slug: string; entity_id: string; related_slug: string }[] = await requestData.entityManager.query(
      `SELECT sh.slug AS input_slug, sh.entity_id, all_slugs.slug AS related_slug
       FROM slug_history sh
       INNER JOIN slug_history all_slugs ON all_slugs.entity_id = sh.entity_id
       WHERE sh.slug = ANY($1::text[])`,
      [slugs],
    );
    if (rows.length === 0) {
      return entitlements;
    }

    // Group by entity: which of the input slugs matched it (to gather capabilities from), and
    // every slug it has ever had (to write the merged result to).
    const inputSlugsByEntity = new Map<string, Set<string>>();
    const relatedSlugsByEntity = new Map<string, Set<string>>();
    for (const { input_slug, entity_id, related_slug } of rows) {
      if (!inputSlugsByEntity.has(entity_id)) {
        inputSlugsByEntity.set(entity_id, new Set());
        relatedSlugsByEntity.set(entity_id, new Set());
      }
      inputSlugsByEntity.get(entity_id)!.add(input_slug);
      relatedSlugsByEntity.get(entity_id)!.add(related_slug);
    }

    const matchedInputSlugs = new Set(rows.map(row => row.input_slug));
    const expanded = grantsMap();

    // Unmatched keys (e.g. spatial_filter) pass through unchanged.
    for (const slug of slugs) {
      if (!matchedInputSlugs.has(slug)) {
        expanded[slug] = entitlements[slug]!;
      }
    }

    // For each entity, merge the capabilities held under any of its matched input slugs, then
    // write that merged list under every slug the entity has ever had.
    for (const [entityId, matchedSlugsForEntity] of inputSlugsByEntity) {
      let merged: Capability[] = [];
      for (const inputSlug of matchedSlugsForEntity) {
        merged = mergeCapabilities(merged, entitlements[inputSlug]!);
      }
      for (const relatedSlug of relatedSlugsByEntity.get(entityId)!) {
        expanded[relatedSlug] = merged;
      }
    }

    return expanded;
  };

  /**
   * The external grants for the caller's token, from the per-token cache when it holds them (see
   * ADR-0062). Parallel calls with one token share a single fetch. Only a valid reply is cached: an
   * error or a discarded reply degrades to no external grants and is fetched again next time.
   * A request with the cache-bypass header (ADR-0028), or any request while ENTITLEMENTS_CACHE_TTL_MS
   * is 0 or less, always fetches and leaves the cache untouched. A Plugin token gets no external
   * grants: its user's local grants only.
   */
  async callEntitlementsEndpoint(requestData: RequestData): Promise<Entitlements> {
    const raw = requestData.token?.raw;
    // A Plugin token is signed by the core: it never leaves for a third party (docs/adr/0065)
    if (!process.env.ENTITLEMENTS_ENDPOINT || !raw || requestData.token?.pluginId) {
      return emptyEntitlements();
    }
    const ttl = getEntitlementsCacheTtlMs();
    if (isCacheBypassed() || ttl <= 0) {
      return (await this.fetchExternalEntitlements(raw)) ?? emptyEntitlements();
    }
    const key = createHash('sha256').update(raw).digest('hex');
    const cached = entitlementsCache.get(key);
    if (cached) {
      return copyEntitlements(cached);
    }
    let pending = inFlightEntitlements.get(key);
    if (!pending) {
      pending = this.fetchExternalEntitlements(raw)
        .then(entitlements => {
          if (entitlements) {
            entitlementsCache.set(key, entitlements, { ttl });
          }
          return entitlements;
        })
        .finally(() => inFlightEntitlements.delete(key));
      inFlightEntitlements.set(key, pending);
    }
    const entitlements = await pending;
    return entitlements ? copyEntitlements(entitlements) : emptyEntitlements();
  }

  /** One call to the external endpoint. `undefined` when it fails or its reply is discarded. */
  private fetchExternalEntitlements = async (raw: string): Promise<Entitlements | undefined> => {
    try {
      const response = await fetch(process.env.ENTITLEMENTS_ENDPOINT!, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${raw}`,
        },
      });
      if (!response.ok) {
        // Logged below, so without the reply's text, which may name the caller. Cancelled to free the connection
        await response.body?.cancel();
        throw new Error(`status ${response.status}`);
      }
      // The external contract stays a flat map, unaffected by this app's own scoping — wrap it
      // under "datasets", the only scope it's ever spoken for (see ADR-0032).
      const datasets = parseExternalEntitlements(await response.json());
      return datasets && { datasets, configs: {} };
    } catch (error) {
      // A JSON parse error quotes the reply's text. Checked by name: `instanceof` fails across Jest's realms
      const isParseError = (error as Error | undefined)?.name === 'SyntaxError';
      log.error('Failed to fetch entitlements from external endpoint, degrading to local entitlements only', {
        error: isParseError ? 'reply is not valid JSON' : getErrorMessage(error),
      });
      return undefined;
    }
  };

  /**
   * The config gates (see ADR 0037), over the grants loaded for the request. Synchronous, no DB
   * access, so `ConfigService.getConfigs` can filter with it.
   */
  canConfig = (requestData: RequestData, key: string, capability: Capability.READ | Capability.WRITE): boolean =>
    !RESERVED_CONFIG_IDS.has(key) &&
    (isPrivilegedCaller(requestData.token) || grantsConfig(requestData.entitlements[EntitlementScope.CONFIGS]?.[key], capability));

  assertConfig = (requestData: RequestData, key: string, capability: Capability.READ | Capability.WRITE): void => {
    if (!this.canConfig(requestData, key, capability)) {
      throw configForbidden(key, capability);
    }
  };

  /**
   * The same gates for one key, on a route that loads no entitlements (docs/adr/0041). Reads only
   * the caller's and EVERYONE's local grants for that key: config items are never granted by the
   * external endpoint, so neither that call nor slug expansion can change the answer.
   */
  canAccessConfig = async (requestData: RequestData, key: string, capability: Capability.READ | Capability.WRITE): Promise<boolean> =>
    isPrivilegedCaller(requestData.token) || this.holdsConfig(requestData, subjectOf(requestData), key, capability);

  /**
   * Whether `subject`, or EVERYONE, holds `capability` on config `key` in the local grants. Any
   * Subject, not only the caller's: an Invite checks its creator's at redemption (docs/adr/0082).
   */
  holdsConfig = async (
    requestData: RequestData,
    subject: string | undefined,
    key: string,
    capability: Capability.READ | Capability.WRITE,
  ): Promise<boolean> => {
    const rows: { capabilities: unknown }[] = await requestData.entityManager.query(
      `SELECT "data"->'configs'->$1::text AS capabilities FROM "entitlements" WHERE "id" = ANY($2::text[]) AND "deleted_at" IS NULL`,
      [key, subject ? [EVERYONE, subject] : [EVERYONE]],
    );
    // A non-array grant is malformed and skipped, as getUserEntitlements skips it.
    const capabilities = rows.flatMap(row => (Array.isArray(row.capabilities) ? (row.capabilities as Capability[]) : []));
    return grantsConfig(capabilities, capability);
  };

  /** The Subjects, EVERYONE included, whose own local grant lets them read config `key`. */
  configHolders = async (requestData: RequestData, key: string): Promise<string[]> => {
    const rows: { id: string; capabilities: unknown }[] = await requestData.entityManager.query(
      `SELECT "id", "data"->'configs'->$1::text AS capabilities FROM "entitlements" WHERE "data"->'configs' ? $1::text AND "deleted_at" IS NULL`,
      [key],
    );
    return rows
      .filter(row => Array.isArray(row.capabilities) && grantsConfig(row.capabilities as Capability[], Capability.READ))
      .map(row => row.id);
  };

  /** The config keys EVERYONE's local grant lets anyone read. */
  configsSharedWithEveryone = async (requestData: RequestData): Promise<Set<string>> => {
    const rows: { configs: Record<string, unknown> | null }[] = await requestData.entityManager.query(
      `SELECT "data"->'configs' AS configs FROM "entitlements" WHERE "id" = $1 AND "deleted_at" IS NULL`,
      [EVERYONE],
    );
    const configs = Object.entries(rows[0]?.configs ?? {});
    return new Set(
      configs
        .filter(([, capabilities]) => Array.isArray(capabilities) && grantsConfig(capabilities as Capability[], Capability.READ))
        .map(([key]) => key),
    );
  };

  /** Removes `subject`'s own grant on config `key`, every Capability at once (docs/adr/0083). */
  revokeConfig = async (requestData: RequestData, subject: string, key: string): Promise<void> => {
    await requestData.entityManager.query(
      `UPDATE "entitlements" SET "data" = jsonb_set("data", '{configs}', ("data"->'configs') - $2::text) WHERE "id" = $1 AND "data"->'configs' ? $2::text`,
      [subject, key],
    );
  };

  /**
   * Self-grants `WRITE` on `key` when `ConfigService.putConfig` creates a plugin item (ADR 0054,
   * 0083). Assumes `requestData.token` is set; its one caller sits behind mandatory `bearerAuth`.
   */
  grantSelfConfigWrite = async (requestData: RequestData, key: string): Promise<void> =>
    this.grantSelf(requestData, { [EntitlementScope.CONFIGS]: { [key]: [Capability.WRITE] } });

  /** Adds `grants` to the caller's own row, keeping what it already holds. */
  grantSelf = async (requestData: RequestData, grants: Entitlements): Promise<void> =>
    this.grantTo(requestData, getSubject(requestData), grants);

  /**
   * Adds `grants` to `subject`'s row, keeping what it already holds. One atomic
   * `INSERT ... ON CONFLICT DO UPDATE` per key, not `findOneBy` + `save`: the same Subject can be
   * granted several keys concurrently, each in its own transaction, and a read-modify-write would
   * lose all but the last writer's key.
   */
  grantTo = async (requestData: RequestData, subject: string, grants: Entitlements): Promise<void> => {
    for (const scope of Object.values(EntitlementScope)) {
      for (const [key, capabilities] of Object.entries(grants[scope] ?? {})) {
        await requestData.entityManager.query(
          `
          INSERT INTO "entitlements" ("id", "data")
          VALUES ($1, jsonb_build_object($2::text, jsonb_build_object($3::text, $4::jsonb)))
          ON CONFLICT ("id") DO UPDATE SET "data" = jsonb_set(
            "entitlements"."data",
            array[$2::text],
            COALESCE("entitlements"."data"->$2::text, '{}'::jsonb) || jsonb_build_object(
              $3::text,
              (
                SELECT jsonb_agg(DISTINCT capability ORDER BY capability)
                FROM jsonb_array_elements_text(
                  COALESCE("entitlements"."data"->$2::text->$3::text, '[]'::jsonb) || $4::jsonb
                ) AS capability
              )
            )
          )
          `,
          [subject, scope, key, JSON.stringify(capabilities)],
        );
      }
    }
  };

  /**
   * `PUT /configs/{configId}/entitlements`'s single entry point: composes the write gate with the
   * generic writer so a caller can't reach `setEntityEntitlements(CONFIGS, ...)` without the check
   * running first — the gate has no other production caller to enforce that ordering itself.
   */
  setConfigEntitlement = async (requestData: RequestData, key: string, entitlements: CapabilityGrants): Promise<CapabilityGrants> => {
    this.assertConfig(requestData, key, Capability.WRITE);
    return this.setEntityEntitlements(requestData, EntitlementScope.CONFIGS, key, entitlements);
  };

  /**
   * `GET /configs/{configId}/entitlements`'s single entry point: composes the read gate with the
   * generic reader, same reasoning as `setConfigEntitlement`.
   *
   * The generic reader returns every subject holding a grant — every other subject's email/id, not
   * only the caller's own. That's fine for a privileged caller or a `WRITE` holder (managing the
   * ACL needs to see it in full), but a caller let in on `READ` alone would otherwise turn this
   * into an email-enumeration endpoint for anyone the config's (non-admin) owner ever grants
   * `READ` to — including `EVERYONE`, which a non-admin owner can grant same as any other subject.
   * A `READ`-only caller is therefore handed only their own entry, plus `EVERYONE`'s (never an
   * individual identity, so safe to reveal — and how the caller can tell their `READ` came from
   * being individually named vs. covered by `EVERYONE`).
   */
  getConfigEntitlement = async (requestData: RequestData, key: string): Promise<CapabilityGrants> => {
    this.assertConfig(requestData, key, Capability.READ);
    const grants = await this.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, key);
    if (this.canConfig(requestData, key, Capability.WRITE)) {
      return grants;
    }

    const subject = getSubject(requestData);
    return Object.fromEntries(Object.entries(grants).filter(([grantee]) => grantee === subject || grantee === EVERYONE));
  };

  /**
   * The current slugs of the requested Datasets that exist for the caller (docs/adr/0057), once
   * `capability` is checked on each. Filters first: a 403 on an unpublished private Dataset would
   * confirm that it exists. Checks every Dataset it found, so no slug skips the check (docs/adr/0071).
   * With `requireAll`, an absent Dataset is a 404 instead of being left out (docs/adr/0073).
   */
  async enforceDatasetEntitlements(
    requestData: RequestData,
    slugs: string[],
    capability: Capability.PREVIEW | Capability.DOWNLOAD,
    options: { requireAll?: boolean } = {},
  ): Promise<string[]> {
    const datasets = await existingDatasets(requestData, slugs, options);
    const denied = datasets.find(dataset => !datasetCapabilities(requestData, dataset).includes(capability));
    if (denied) {
      throw new ErrorResponse(`User does not have ${capability} entitlement for datasets ${denied.slug}`, StatusCodes.FORBIDDEN);
    }
    return datasets.map(dataset => dataset.slug);
  }

  /**
   * A dashboard is readable only with `preview` on each private Dataset in its `datasets` (ADR-0079).
   * Throws the denial of `configDatasetsDenials` as a 403 with its two extension members.
   */
  async assertConfigDatasets(requestData: RequestData, configId: string, data: unknown): Promise<void> {
    const denial = (await this.configDatasetsDenials(requestData, [{ id: configId, data }])).get(configId);
    if (denial) {
      throw new ErrorResponse(`User lacks access to datasets of dashboard ${configId}`, StatusCodes.FORBIDDEN, denial);
    }
  }

  /**
   * The configs among `configs` that the dashboard dataset check blocks for the caller, each mapped
   * to what blocks it (ADR-0079). Checks only `dashboards` Config Kind ids, and a Privileged caller
   * passes. `datasets` names, by current slug, the private Datasets without `preview` that take
   * Access Requests: one that doesn't still blocks, but isn't listed. An unpublished or deleted
   * Dataset sets only `has_unavailable_datasets`, so its id is not revealed (docs/adr/0057). Looks
   * up the Datasets of all configs in one query, and loads the caller's own grants once when a
   * Dataset is private, as some routes that call it load none.
   */
  async configDatasetsDenials(
    requestData: RequestData,
    configs: { id: string; data: unknown }[],
  ): Promise<Map<string, DashboardDatasetsDenial>> {
    const checked = configs
      .filter(config => this.checksConfigDatasets(requestData, config.id))
      .map(config => ({ id: config.id, slugs: dashboardDatasetSlugs(config.data) }));
    const datasetByName = await existingDatasetsByName(requestData, [...new Set(checked.flatMap(config => config.slugs))]);
    const hasPrivate = [...datasetByName.values()].some(dataset => dataset.visibility === 'private');
    const caller = hasPrivate
      ? { ...requestData, entitlements: await this.getUserEntitlements(requestData, subjectOf(requestData)) }
      : requestData;
    const denials = new Map<string, DashboardDatasetsDenial>();
    for (const { id, slugs } of checked) {
      const hasUnavailable = slugs.some(slug => !datasetByName.has(slug));
      const denied = slugs.flatMap(slug => {
        const dataset = datasetByName.get(slug);
        return dataset && !datasetCapabilities(caller, dataset).includes(Capability.PREVIEW) ? [dataset] : [];
      });
      if (denied.length > 0 || hasUnavailable) {
        // Only those the caller can ask for, in the dashboard's order and once each; the others still block it
        const requestable = new Set(denied.filter(dataset => dataset.allow_access_requests).map(dataset => dataset.slug));
        denials.set(id, { datasets: [...requestable], has_unavailable_datasets: hasUnavailable });
      }
    }
    return denials;
  }

  /** `assertConfigDatasets` on the stored config item. Reads the row only when the check applies. */
  async assertStoredConfigDatasets(requestData: RequestData, configId: string): Promise<void> {
    if (!this.checksConfigDatasets(requestData, configId)) {
      return;
    }
    const row = await requestData.entityManager.getRepository(JsonStorage).findOneBy({ id: configId });
    await this.assertConfigDatasets(requestData, configId, row?.data);
  }

  /** Whether the dashboard dataset check applies: a `dashboards` Config Kind id and a caller that is not privileged. */
  private checksConfigDatasets = (requestData: RequestData, configId: string): boolean =>
    !isPrivilegedCaller(requestData.token) && hasConfigKind(configId, ConfigKind.DASHBOARDS);
}
