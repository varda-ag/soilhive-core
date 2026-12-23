import { useTranslation } from 'react-i18next';
import { Navigate, Route, Routes } from 'react-router';

import { useAuthContext } from '../../auth/AuthContextProvider';
import { AuthModes } from '../../auth/types';
import { ProfileSidebar } from 'components/Profile/ProfileSidebar/ProfileSidebar';
import { SignInPrompt } from 'components/SignInPrompt/SignInPrompt';
import { PROFILE_ROUTE, PROFILE_ROUTES } from 'configuration/routes';
import { DataRequests } from './DataRequests/DataRequests';
import { MyProfile } from './MyProfile/MyProfile';
import { SavedSearches } from './SavedSearches/SavedSearches';

import styles from './Profile.module.scss';

// The signed-in user's own pages (SP-5989), with their menu down the left (SP-6151). Anonymous
// visitors are asked to sign in here rather than bounced, so a sign-in returns them to the URL they
// opened. Without sign-in there is no user.
export function Profile() {
  const { t } = useTranslation('common');
  const { isLoading, isAuthenticated, authMode } = useAuthContext();

  if (isLoading) return null;

  if (authMode === AuthModes.NONE) return <Navigate to="/" replace />;

  if (!isAuthenticated) {
    return <SignInPrompt title={t('auth.sign_in_prompt.title', { name: t('auth.sign_in_prompt.profile') })} />;
  }

  return (
    <div className={styles.Profile}>
      <ProfileSidebar />
      <main className={styles.Content}>
        <Routes>
          {/* The first item of the menu (SP-6202). "Go to profile page" after an access request
              links to the requests by their own address to show its status */}
          <Route index element={<Navigate to={PROFILE_ROUTES.MY_PROFILE} replace />} />
          <Route path={PROFILE_ROUTES.MY_PROFILE} element={<MyProfile />} />
          <Route path={PROFILE_ROUTES.SAVED_SEARCHES} element={<SavedSearches />} />
          <Route path={`${PROFILE_ROUTES.DATA_REQUESTS}/*`} element={<DataRequests />} />
          <Route path="*" element={<Navigate to={PROFILE_ROUTE} replace />} />
        </Routes>
      </main>
    </div>
  );
}
