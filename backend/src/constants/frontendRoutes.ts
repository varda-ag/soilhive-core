/**
 * The frontend's routes the backend links to, all of them here. They must match the frontend's own:
 * frontend/src/configuration/routes.ts, and ADMIN_PATHS in frontend/src/configuration/admin.ts.
 */
export const FRONTEND_ROUTES = {
  // Where super-admins edit the Admin Recipients. Not built yet: SP-6162 adds it, under this path or another
  NOTIFICATION_EMAILS: '/admin/notification-emails',
  // Where a person turns off the emails about their own requests and Invites. Not built yet: SP-6165 adds it
  PROFILE_EMAILS: '/profile/emails',
  // Followed by the Dataset's id
  ADMIN_DATASET: '/admin/datasets/edit',
  ADMIN_USER_REQUESTS: '/admin/user-requests',
  ADMIN_ACCESS_REQUESTS: '/admin/user-requests/private-datasets',
  ADMIN_MORE_DATA_REQUESTS: '/admin/user-requests/additional-data',
  PROFILE_REQUESTS: '/profile/data-requests',
  PROFILE_ACCESS_REQUESTS: '/profile/data-requests/private-datasets',
  PROFILE_MORE_DATA_REQUESTS: '/profile/data-requests/additional-data',
  // Followed by # and the Invite's token. Not built yet: openapi.yaml names it (InviteCreated). Until it is, the app
  // opens the map instead and the token is lost, so an emailed Invite can't be redeemed
  INVITE: '/invite',
} as const;
