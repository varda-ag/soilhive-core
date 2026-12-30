# Account Deletion deletes what is only the person's and marks the rest deleted-user

**Status:** Accepted (SP-6179) — settles what ADR 0094 left open

A signed-in person can now delete the data the platform holds about them. `DELETE /me` deletes what is only theirs. In records that other people rely on, it replaces their name with the marker `deleted-user`. It doesn't touch their Sign-in account at the identity provider.

- **Who may.** Only a person, and only in `oidc` mode. In `password` and `none` mode there is no personal data to delete, so the answer is a 404 Not Found. Machine callers and super-admins are refused; data admins are not. The access token must be at most 5 minutes old, by its `iat`.
- **Deleted.** Entitlements, Filters, Saved Searches, User Requests, Invites sent to them, Preferences, Sign-in email, jobs with their Export Bundles, Runs that no config item gates, emails about their own requests, and the plugin config items that nobody else can read. `everyone` counts as somebody else, unlike in a Leave (ADR 0083).
- **Kept without the name.** Datasets, Files, mappings, Raster Filters, Invites they made, decisions on other people's User Requests, and the config items others can read. Their pending Invites on config items are withdrawn, as nobody is left who may share those.
- **Kept because something names it.** A Filter stays if another person's Saved Search or User Request names it, or if a kept config item or its Runs do. The marker becomes its owner, and its hash is cleared. A Run that a kept config item names stays too. The core doesn't know what a plugin saves in an item, so it looks for the ids anywhere in it.
- **One transaction, at most 10 seconds.** Past `ACCOUNT_DELETION_TIMEOUT_MS` the request's transaction rolls back with a 503 Service Unavailable, and calling again does the rest. A rollback doesn't bring back cancelled jobs, deleted Bundles or the scores of deleted Soil Index Runs. The Bundles are deleted before the commit, because the jobs deleted in the same transaction are the only record of where they are.
- **The marker is nobody's Subject.** `getSubject` refuses a token whose Subject would be `deleted-user`, because its holder would own every Filter kept under the marker.

## Considered options

- **A background job.** It would need a record of who is being deleted, and the person could go on creating data meanwhile.
- **Hand the person's records to an admin.** The records would then say that the admin made them.

## Consequences

- `iat` is the time the token was issued, and a silent renew gives a new one. So the check stops an old token from being used, but doesn't prove that the person has just typed their password.
- A job that is still running when its person is deleted loses its row. An Export or a Run then stops, as if cancelled. A load or a publish runs to its end and records the marker (`jobEditor`).
- pg-boss deletes a finished job after 7 days. An Export Bundle or a Run older than that can't be tied to a person any more, so it stays. Neither holds a name.
- Map links that name a deleted Filter stop working, as ADR 0089 accepts.
- A new column that names a person must be handled in `data-layer/AccountDeletion.ts`. A test lists them all, and fails on one it doesn't know.
