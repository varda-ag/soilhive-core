# Access Requests are one kind of User Request in shared tables

**Status:** Accepted (SP-6082)

An **Access Request** is now the `access` kind of a **User Request**. The other kinds are `more_data`, `wrong_data` and `suggestion`. All four are stored in `user_requests`, and the Datasets they name are stored in `user_request_items`: these are the old Access Request tables, renamed. Only an Access Request's items carry a decision. The other kinds leave the decision columns null, so the one-pending-per-Dataset index and the Purge cleanup, both `WHERE status = 'pending'`, still touch Access Requests only.

Every request stores its own `status`. For an Access Request it follows its items and is updated while the request row is locked, so two admins deciding at the same time can't leave it pending. Any other kind is finished when an admin closes it, with a `reason` for the requester.

The API moved from `/access-requests` to `/user-requests` with no alias: only the core frontend, released with the backend, called it. The Plugin hooks `useAccessRequestCreate` and `useMyAccessRequests` keep their names and types, and now make and list Access Requests only: the dashboards Plugin uses them and is deployed apart from the core.

## Considered options

- **A separate link table for wrong data and more data**: rejected. Each table would hold only columns it uses, but reading the Datasets of a request would mean reading two tables.
- **Deriving `status` from the items for every kind**: rejected. A request that isn't an Access Request has no pending item to derive it from.
- **Keeping `/access-requests` as an alias**: rejected. It would give two ways to make an Access Request, and no caller needed it.
- **Replacing the Plugin hooks with ones that take a kind**: rejected. The dashboards Plugin would break until it was redeployed alongside the core. Hooks for the other kinds can be added when a Plugin needs them.

## Consequences

- Each kind other than `access` is turned on in the theme config (`userRequests`), and it is off by default. A Subject may have at most 10 pending requests of each such kind.
- A Subject may send at most 20 requests in any 24 hours, over all four kinds and with withdrawn ones counted (SP-6163). Where the deployment sends email and has Admin Recipients who chose to hear about User Requests, each request emails them, and the limits on pending requests alone would let someone send and withdraw without end.
- `admin_notes` is one text, and the last write wins. Only callers with the data-admin or super-admin scope see it or edit it.
