# Account Deletion deletes what is only the person's and marks the rest deleted-user

**Status:** Accepted (SP-6179) — settles what ADR 0094 left open

A signed-in person can now delete the data the platform holds about them. `DELETE /me` deletes what is only theirs. In records that other people rely on, it replaces their name with the marker `deleted-user`. It doesn't touch their Sign-in account at the identity provider.

- **Who may.** Only a person, and only in `oidc` mode. In `password` and `none` mode there is no personal data to delete, so the answer is a 404 Not Found. Machine callers and super-admins are refused; data admins are not. The access token must be at most 5 minutes old, by its `iat`.
- **Deleted.** Entitlements, Saved Searches, User Requests, Invites sent to them, Preferences, Sign-in email, jobs with their Export Bundles, Runs that no config item gates, emails about their own requests, and the plugin config items that nobody else can read. `everyone` counts as somebody else, unlike in a Leave (ADR 0083).
- **Kept without the name.** Datasets, Files, mappings, Raster Filters, Invites they made, decisions on other people's User Requests, and the config items others can read. Their pending Invites on config items are withdrawn, as nobody is left who may share those.
- **Every Filter is kept.** Other people's Saved Searches, User Requests, Map links and config items may name one, and a Map link leaves no trace here. Its owner becomes `deleted-user-` and a random UUID, its name is cleared, and its hash stays. The name can be that of a file the person uploaded for a Run. Each Filter gets its own UUID. One person can have two Filters with the same hash, one under their Subject and one under their `sub`, and the index on owner and hash (ADR 0007) would refuse them under one owner. A UUID shared by all their Filters would also show that they were one person's.
- **A Run is kept if a kept config item names it.** The core doesn't know what a plugin saves in an item, so it looks for the ids anywhere in it.
- **One transaction, at most 10 seconds.** Past `ACCOUNT_DELETION_TIMEOUT_MS` the request's transaction rolls back with a 503 Service Unavailable, and calling again does the rest. A rollback doesn't bring back cancelled jobs, deleted Bundles or the scores of deleted Soil Index Runs. The Bundles are deleted before the commit, because the jobs deleted in the same transaction are the only record of where they are.
- **The marker is nobody's Subject.** `getSubject` refuses a token whose Subject would be `deleted-user`, because its holder would see, and could withdraw, the Invites kept under the marker.

## Considered options

- **A background job.** It would need a record of who is being deleted, and the person could go on creating data meanwhile.
- **Delete the Filters nothing names.** It would leave fewer areas behind, but it needs a search through every table and config item that can name one, and it breaks the Map links other people hold.
- **Clear the hash and use the plain marker for Filters too.** Simpler, as the index skips a Filter without a hash, but it loses the hash.
- **Hand the person's records to an admin.** The records would then say that the admin made them.

## Consequences

- `iat` is the time the token was issued, and a silent renew gives a new one. So the check stops an old token from being used, but doesn't prove that the person has just typed their password.
- A job that is still running when its person is deleted loses its row. An Export or a Run then stops, as if cancelled. A load or a publish runs to its end and records the marker (`jobEditor`).
- pg-boss deletes a finished job after 7 days. An Export Bundle or a Run older than that can't be tied to a person any more, so it stays. Neither holds a name.
- The areas the person drew or uploaded stay, with the criteria and the dates, and whoever has a Filter's id can still read it. The area may still point to a person, as a single farm does to its owner. An uploaded File keeps its own name.
- The person's own Map links keep working. If they sign in again, they start with no Filters.
- A new column that names a person must be handled in `data-layer/AccountDeletion.ts`. A test lists them all, and fails on one it doesn't know.
