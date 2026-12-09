import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import Backend from 'i18next-http-backend';
import { withBasePath } from '../configuration/basePath';

i18n
  // detect user language
  // learn more: https://github.com/i18next/i18next-browser-languageDetector
  .use(LanguageDetector)
  // pass the i18n instance to react-i18next.
  .use(initReactI18next)
  // i18next-http-backend
  // loads translations from your server
  // https://github.com/i18next/i18next-http-backend
  .use(Backend)
  // init i18next
  // for all options read: https://www.i18next.com/overview/configuration-options
  .init({
    fallbackLng: 'en',
    // Only English has UI text, so every browser language resolves to 'en' and
    // each namespace is fetched once. Plugins add their text under 'en' too.
    supportedLngs: ['en'],
    // Every page uses 'common'; there is no 'translation' namespace.
    ns: ['common'],
    defaultNS: 'common',
    backend: {
      loadPath: withBasePath('/locales/{{lng}}/{{ns}}.json'),
    },
    interpolation: {
      escapeValue: false, // not needed for react as it escapes by default
    },
    /*resources: {
      en: {
        translation: {
          filtering_sidebar_parametres: {
            search_placeholder: "Search soil properties"
          }
        }
      }
    }*/
  });

export default i18n;
