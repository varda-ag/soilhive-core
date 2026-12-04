import { useTranslation } from 'react-i18next';
import Skeleton from 'react-loading-skeleton';

import { htmlDisplay } from '../../utilities/html-display';
import { SiteFooter } from 'components/SiteFooter/SiteFooter';

import styles from './LegalPageTemplate.module.scss';

interface Props {
  htmlContent: string;
  title: string;
  bannerImage: string;
  latestUpdate?: string;
  isLoading?: boolean;
}

export default function LegalPageTemplate({ htmlContent, title, bannerImage, latestUpdate, isLoading }: Props) {
  const { t } = useTranslation('common');

  if (isLoading) {
    return <Skeleton></Skeleton>;
  }

  return (
    <div className={styles.Layout}>
      <div className={styles.Banner}>
        <div className={styles.Left}>
          <h1 className={styles.Title}>{title}</h1>
          {!!latestUpdate && <p className={styles.LatestUpdate}>{t('legal_page.latest_update', { date: latestUpdate })}</p>}
        </div>
        <img src={bannerImage} className={styles.BannerImage} />
      </div>

      <main className={styles.Main}>
        <article className={styles.Content}>{htmlDisplay(htmlContent)}</article>
        <aside className={styles.Sidebar}></aside>
      </main>

      <SiteFooter className={styles.Footer} />
    </div>
  );
}
