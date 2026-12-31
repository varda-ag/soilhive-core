# The map is a Map link that names its Filters by id

**Status:** Accepted (SP-6099) — amends ADR 0075

> **Amended by docs/adr/0094.** A signed-in person can now keep a Map link under a name, as a Saved Search. The saved-view record rejected below was for the live address bar, which still writes none.

Home's URL must give anyone who opens it, signed in or not, the map as it was: the **Viewport**, the selection, the Filter criteria, the ticked Datasets, the Dataset list's search and Coverage map on or off. The URL names the page's two Filters by id, `filterId` (the full Filter) and `coverageFilterId` (the one the coverage and Dataset list queries use, without Data type and Data access). Opening it reads them with `GET /data-filters/{id}`, which any caller may do, and creates no Filter. The rest are readable params: `bbox` (5 decimals, placing the camera only, since the AOI comes from the Filter), `selectionType` (only when something is selected), `locationName`, `datasets` or `allDatasets=true`, `search` and `coverageMap`. Home reads the URL once when it loads and writes it, replacing the history entry, after each new Filter id. A bare `/` stays bare until the first change. If either Filter answers 404, Home shows a warning and opens plain, applying nothing from the link. No backend change.

## Considered options

- **Readable params for the criteria and the selection's shape**: rejected. A country or uploaded shape is thousands of points, longer than chat apps, email and proxies keep, and the criteria would need a second encoding beside the API's.
- **Rebuilding the Filter from the URL and POSTing it on open**: rejected. Filters are deduplicated per Subject, so anyone but the sender would get a new Filter, not the one linked.
- **One Filter, with a flag on `/coverage` and `/datasets` to leave out Data type and Data access**: the better design, but it needs a backend change. Left for later.
- **A saved-view record with its own id**: rejected. A new table and anonymous writes, and a live address bar would write one on every change.
- **Compressed state in the hash**: rejected. Still too long with real shapes, and unreadable.
- **A history entry per change**: rejected. Back and Forward would have to put state back on the map, a two-way sync, for an undo nobody asked for.
- **Recreating a missing coverage Filter from the full one**: rejected. A link opens as sent or warns.

## Consequences

- Every format ever written must keep working, since links get pasted into emails and documents.
- A Map link works only while its Filters exist. Account Deletion keeps a person's Filters, without their name, so it breaks no link (ADR 0097). A future age-based cleanup of Filters (ADR 0007) can't judge by `updated_at` alone, since opening a link only reads its Filters.
- Anyone with a Map link can read its AOI shape, as with `/explore` links.
- "Select all" is a flag, so the visitor gets every Dataset they can tick. Single ticks they can't use stay in the URL with no effect, and count once a sign-in grants access.
- Amends ADR 0075: on Home, a sign-in brings the state back through the URL it returns to, not `pageState`, so the header's Log in keeps it too. `/explore` and `/download` put only the Home URL in `pageState`, for Back after a sign-in. The Download Summary's own `pageState` is unchanged.
- The filter panel is rebuilt from the Filter's criteria, where every Data type ticked and none ticked are the same, as are both Data access options and neither: a link opens with none ticked.
- The params avoid the names an OIDC callback adds (`code`, `state`, `error`, `iss`, `session_state`).
