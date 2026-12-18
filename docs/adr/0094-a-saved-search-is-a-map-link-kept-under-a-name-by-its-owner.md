# A Saved Search is a Map link kept under a name by its owner

**Status:** Accepted (SP-6147) — amends ADR 0089

A signed-in person can now keep the map and open it again later, from the map's filter panel or from their profile. A **Saved Search** stores Home's Map link (ADR 0089) as the columns of a new `saved_searches` table: the two Filter ids, `bbox`, `selection_type`, `location_name`, `datasets` or `all_datasets`, `search` and `coverage_map`, plus a `name` and `show_in_filter_panel`. Opening one is opening its Map link. The API is `/saved-searches`: `GET` lists the caller's own, newest first, and `POST` saves one. `GET`, `PATCH` and `DELETE /saved-searches/{id}` read, change and delete one. Each one comes with its full Filter's criteria and area, so the filter panel and the profile table need no read per Filter.

- **Its owner's alone.** The owner is the Subject that saved it. Every other caller gets a 404 Not Found for it, admins included: they have no extra rights here. A signed-out caller gets a 401 Unauthorized, and a Plugin token is refused, as no Plugin Backend needs them.
- **One per Filter.** A person keeps one Saved Search per full Filter id. Saving the same Filter again is a 409 Conflict that carries the saved one's id, and the map then offers to update it. Filters are deduplicated per owner (ADR 0007), so the same area and criteria give the same Filter only within one owner: a Map link that names another person's Filter, or one made signed out, and the person's own Filter for the same place make two Saved Searches. A `PATCH` with a new `map_link` replaces the saved one as a whole, under the same rule. The checks and the write run under a lock per owner, so two tabs can't both pass them.
- **At most 100 per person.** The 101st is a 429 Too Many Requests that asks them to delete one first.
- **Its Filters stay.** Both foreign keys are `RESTRICT`, as on User Requests: a Filter can't be deleted while a Saved Search names it. Deleting a Saved Search deletes the row and leaves its Filters, which Map links may still name. A Saved Search may name another person's Filters, as a Map link may.
- **Times with their zone.** `created_at` and `updated_at` are `timestamptz`, unlike BaseTable's, as the profile shows when a search was saved.

## Considered options

- **Store the Map link's query string.** It would follow every new param for free, but the Filter ids would be hidden in a string: nothing could keep the Filters from being deleted, and the backend could not return their area and criteria.
- **Several Saved Searches of one Filter.** The map could not tell which one to update, and a double click or a second tab would make copies.
- **A soft delete.** Nothing needs a deleted Saved Search back, and it would keep its Filters alive.
- **No limit.** The list comes in one call, and each Saved Search keeps two Filters for as long as it lasts.

## Consequences

- Amends ADR 0089, which rejected a saved-view record with its own id. That option was for the live address bar, which would write one on every change. A Saved Search is written only when a signed-in person asks.
- A new Map link param needs a column here and in `saved-searches.yaml`. Saved Searches made before it open without it.
- A future age-based cleanup of Filters (ADR 0007) must skip the Filters a Saved Search names; the foreign keys refuse to delete them anyway.
- A future Account Deletion must delete the person's Saved Searches, found by their Subject, before it deletes their Filters. It can't delete a Filter that another person's Saved Search names, as the foreign keys refuse it, just as they do for a User Request that names it. Account Deletion must decide what happens to such a Filter, once for both.
