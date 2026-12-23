import { useTranslation } from 'react-i18next';

import { TextInput } from 'components/UI';
import { useAuthContext } from '../../../auth/AuthContextProvider';

import styles from './MyProfile.module.scss';

// The signed-in user's own data, as their sign-in gives it (SP-6202). Read only for now: changing it
// comes later, with a button to save the changes, and until then a value the sign-in lacks is left
// empty, with no example to type over.
export function MyProfile() {
  const { t } = useTranslation('profile');
  const { user } = useAuthContext();
  const profile = user?.profile;

  const field = (name: 'name' | 'surname' | 'company' | 'email', value?: string, type?: 'text' | 'email') => (
    <TextInput
      name={name}
      type={type}
      size="medium"
      label={t(`my_profile.personal_data.${name}`)}
      value={value?.trim() ?? ''}
      inputClassName={styles.Field}
      isReadOnly
    />
  );

  return (
    <div className={styles.MyProfile}>
      <section className={styles.Card}>
        <h1 className={styles.Title}>{t('my_profile.personal_data.title')}</h1>
        <div className={styles.Fields}>
          {field('name', profile?.given_name)}
          {field('surname', profile?.family_name)}
          {field('company', profile?.user_organisation)}
          {field('email', profile?.email, 'email')}
        </div>
      </section>
    </div>
  );
}
