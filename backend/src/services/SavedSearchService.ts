import { StatusCodes } from 'http-status-codes';
import SavedSearchEntity from '../entities/SavedSearch';
import { RequestData } from '../interfaces/RequestData';
import {
  SAVED_SEARCH_MAX_PER_SUBJECT,
  type SavedMapLink,
  type SavedSearchCreateBody,
  type SavedSearchUpdateBody,
  type SavedSearchView,
  type SelectionType,
} from '../types/SavedSearches';
import { getSubject } from '../utils/auth';
import { ErrorResponse } from '../utils/error';

const invalid = (message: string) => new ErrorResponse(message, StatusCodes.BAD_REQUEST);

/** Also for another person's: admins have no more rights over a Saved Search than anyone else. */
const notFound = () => new ErrorResponse('Saved search not found', StatusCodes.NOT_FOUND);

const nameOf = (value: string): string => {
  const name = value.trim();
  if (!name) {
    throw invalid('name must not be blank');
  }
  return name;
};

interface ViewRow {
  id: string;
  name: string;
  show_in_filter_panel: boolean;
  filter_id: string;
  coverage_filter_id: string;
  bbox: SavedMapLink['bbox'];
  selection_type: SelectionType | null;
  location_name: string | null;
  datasets: string[];
  all_datasets: boolean;
  search: string;
  coverage_map: boolean | null;
  area_m2: number;
  parameters: SavedSearchView['parameters'];
  created_at: Date;
  updated_at: Date;
}

// The full Filter's criteria and area come along, so a list needs no read per Filter
const VIEW_QUERY = `
  SELECT s.id, s.name, s.show_in_filter_panel, s.filter_id, s.coverage_filter_id, s.bbox, s.selection_type,
    s.location_name, s.datasets, s.all_datasets, s.search, s.coverage_map, s.created_at, s.updated_at,
    COALESCE(f.filter->'parameters', '{}'::jsonb) AS parameters,
    COALESCE((
      SELECT SUM(ug.area)
      FROM data_filter_user_geometries dfug
      JOIN user_geometries ug ON ug.id = dfug.user_geometry_id
      WHERE dfug.data_filter_id = s.filter_id
    ), 0)::double precision AS area_m2
  FROM saved_searches s
  JOIN data_filters f ON f.id = s.filter_id
  WHERE s.owner = $1`;

const viewOf = (row: ViewRow): SavedSearchView => ({
  id: row.id,
  name: row.name,
  show_in_filter_panel: row.show_in_filter_panel,
  map_link: {
    filter_id: row.filter_id,
    coverage_filter_id: row.coverage_filter_id,
    bbox: row.bbox,
    selection_type: row.selection_type,
    location_name: row.location_name,
    datasets: row.datasets,
    all_datasets: row.all_datasets,
    search: row.search,
    coverage_map: row.coverage_map,
  },
  area_m2: row.area_m2,
  parameters: row.parameters,
  created_at: row.created_at,
  updated_at: row.updated_at,
});

/** Saved Searches: a Map link a person keeps under a name, for themselves only (docs/adr/0094). */
export default class SavedSearchService {
  /** The caller's own, newest first. */
  listMine = async (requestData: RequestData): Promise<SavedSearchView[]> => {
    const rows: ViewRow[] = await requestData.entityManager.query(`${VIEW_QUERY} ORDER BY s.created_at DESC, s.id DESC`, [
      getSubject(requestData),
    ]);
    return rows.map(viewOf);
  };

  getMine = async (requestData: RequestData, id: string): Promise<SavedSearchView> =>
    this.viewFor(requestData, getSubject(requestData), id);

  create = async (requestData: RequestData, body: SavedSearchCreateBody): Promise<SavedSearchView> => {
    const owner = getSubject(requestData);
    const name = nameOf(body.name);
    const mapLink = await this.mapLinkOf(requestData, body.map_link);
    await this.lockOwner(requestData, owner);
    await this.assertNotSaved(requestData, owner, mapLink.filter_id);
    const [row]: { count: number }[] = await requestData.entityManager.query(
      `SELECT count(*)::int AS count FROM saved_searches WHERE owner = $1`,
      [owner],
    );
    if (row!.count >= SAVED_SEARCH_MAX_PER_SUBJECT) {
      throw new ErrorResponse(
        `You already have ${SAVED_SEARCH_MAX_PER_SUBJECT} saved searches: delete one to save another`,
        StatusCodes.TOO_MANY_REQUESTS,
      );
    }
    const { raw } = await requestData.entityManager
      .createQueryBuilder()
      .insert()
      .into(SavedSearchEntity)
      .values({ owner, name, show_in_filter_panel: body.show_in_filter_panel ?? false, ...mapLink })
      .returning('id')
      .execute();
    return this.viewFor(requestData, owner, (raw[0] as { id: string }).id);
  };

  /** Changes what the body gives; a `map_link` replaces the saved one as a whole. */
  update = async (requestData: RequestData, id: string, body: SavedSearchUpdateBody): Promise<SavedSearchView> => {
    const owner = getSubject(requestData);
    await this.lockOwner(requestData, owner);
    const repository = requestData.entityManager.getRepository(SavedSearchEntity);
    const current = await repository.findOneBy({ id, owner });
    if (!current) {
      throw notFound();
    }
    const changes: Partial<SavedSearchEntity> = {};
    if (body.name !== undefined) {
      changes.name = nameOf(body.name);
    }
    if (body.show_in_filter_panel !== undefined) {
      changes.show_in_filter_panel = body.show_in_filter_panel;
    }
    if (body.map_link !== undefined) {
      Object.assign(changes, await this.mapLinkOf(requestData, body.map_link));
    }
    if (changes.filter_id !== undefined && changes.filter_id !== current.filter_id) {
      await this.assertNotSaved(requestData, owner, changes.filter_id);
    }
    // updated_at moves on every write, even one that changes nothing
    await repository.update({ id, owner }, changes);
    return this.viewFor(requestData, owner, id);
  };

  delete = async (requestData: RequestData, id: string): Promise<void> => {
    const { affected } = await requestData.entityManager.getRepository(SavedSearchEntity).delete({ id, owner: getSubject(requestData) });
    if (!affected) {
      throw notFound();
    }
  };

  private viewFor = async (requestData: RequestData, owner: string, id: string): Promise<SavedSearchView> => {
    const [row]: ViewRow[] = await requestData.entityManager.query(`${VIEW_QUERY} AND s.id = $2`, [owner, id]);
    if (!row) {
      throw notFound();
    }
    return viewOf(row);
  };

  /** The Map link with its defaults filled in, once its Filters are known to exist. */
  private mapLinkOf = async (requestData: RequestData, link: SavedMapLink): Promise<Required<SavedMapLink>> => {
    const selection_type = link.selection_type ?? null;
    const location_name = link.location_name?.trim() || null;
    if (location_name && !selection_type) {
      throw invalid('location_name comes only with selection_type');
    }
    const all_datasets = link.all_datasets ?? false;
    const datasets = [...new Set(link.datasets ?? [])];
    if (all_datasets && datasets.length > 0) {
      throw invalid('datasets comes only without all_datasets');
    }
    for (const filterId of new Set([link.filter_id, link.coverage_filter_id])) {
      await this.assertFilterExists(requestData, filterId);
    }
    return {
      filter_id: link.filter_id,
      coverage_filter_id: link.coverage_filter_id,
      bbox: link.bbox,
      selection_type,
      location_name,
      datasets,
      all_datasets,
      search: link.search ?? '',
      coverage_map: link.coverage_map ?? null,
    };
  };

  /** Whoever owns it: a Map link may name another person's Filters (docs/adr/0089). */
  private assertFilterExists = async (requestData: RequestData, id: string): Promise<void> => {
    const found: unknown[] = await requestData.entityManager.query(`SELECT 1 FROM data_filters WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (found.length === 0) {
      throw new ErrorResponse(`Filter ${id} not found`, StatusCodes.NOT_FOUND);
    }
  };

  /** One Saved Search per Filter for each owner: the map offers to update it instead. */
  private assertNotSaved = async (requestData: RequestData, owner: string, filterId: string): Promise<void> => {
    const [saved]: { id: string }[] = await requestData.entityManager.query(
      `SELECT id FROM saved_searches WHERE owner = $1 AND filter_id = $2`,
      [owner, filterId],
    );
    if (saved) {
      throw new ErrorResponse('You already saved this search', StatusCodes.CONFLICT, { saved_search_id: saved.id });
    }
  };

  /** So two saves at once can't both pass the checks for one owner. */
  private lockOwner = async (requestData: RequestData, owner: string): Promise<void> => {
    await requestData.entityManager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`saved-searches:${owner}`]);
  };
}
