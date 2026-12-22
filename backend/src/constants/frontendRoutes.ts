/**
 * The frontend's routes the backend links to, all of them here. They must match the frontend's own:
 * frontend/src/configuration/routes.ts, and ADMIN_PATHS in frontend/src/configuration/admin.ts.
 */
export const FRONTEND_ROUTES = {
  // Where super-admins edit the Admin Recipients. Not built yet: SP-6162 adds it, under this path or another
  NOTIFICATION_EMAILS: '/admin/notification-emails',
  // Where a person turns off the emails about their own requests and Invites. Not built yet: SP-6165 adds it
  PROFILE_EMAILS: '/profile/emails',
} as const;
