import classnames from 'classnames';
import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { appBaseUrl, serverAppBaseUrl } from 'configuration/routes';

import styles from './SiteFooter.module.scss';

const noSubscription = () => () => {};

interface Props {
  className?: string;
}

/** The export README's footer: copyright, then the app's home URL */
export function SiteFooter({ className }: Props) {
  const { t } = useTranslation('common');
  // Only the browser can fall back to its own origin: hydrate with the server's URL, then switch
  const homeUrl = useSyncExternalStore(noSubscription, appBaseUrl, serverAppBaseUrl);

  return (
    <footer className={classnames(styles.Footer, className)}>
      <div className={styles.Container}>
        {/* Around New Year the server's year can differ from the visitor's: keep the server's */}
        <p className={styles.Copy} suppressHydrationWarning>
          {t('site_footer.copy', { year: new Date().getFullYear() })}{' '}
          {homeUrl ? (
            <a className={styles.Link} href={homeUrl} target="_blank" rel="noreferrer">
              {homeUrl}
            </a>
          ) : null}
        </p>
      </div>
    </footer>
  );
}
