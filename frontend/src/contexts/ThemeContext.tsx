import React, { createContext, useState, useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import useConfig, { ConfigNotWritableError, isConfigSaveRefusal } from '../hooks/useConfig';
import { REST_END_POINTS } from '../configuration/api';
import type { DaiConfig, ExportLimits, ThemeColors, ThemeConfig, UserRequestSwitches } from '../types/config';
import type { Plugin } from '../types/plugins';
import useNotifications from 'hooks/useNotifications';
import { useApiQuery } from '../hooks/useApiQuery';
import { defaultColors } from '../configuration/colors';

type ThemeContextType = {
  themeConfig: ThemeConfig;
  logo: string | null;
  isLogoLoading: boolean;
  isLogoError: boolean;
  setLogo: React.Dispatch<React.SetStateAction<string | null>>;
  isLoadingThemeConfig: boolean;
  isThemeConfigError: boolean;
  saveColors: (colors: ThemeColors) => Promise<void>;
  saveDefaultColors: (defaultColors: ThemeColors) => Promise<void>;
  saveMapSettings: (initialBbox: number[], daiConfig: DaiConfig) => Promise<void>;
  saveTermsAndConditions: (termsAndConditionsHtml: string) => Promise<void>;
  savePrivacyPolicy: (privacyPolicyHtml: string) => Promise<void>;
  saveNotificationBanner: (notificationBannerHtml: string) => Promise<void>;
  saveExportLimits: (exportLimits: ExportLimits) => Promise<void>;
  saveMoreDataRequestsEnabled: (isEnabled: boolean) => Promise<void>;
  savePlugins: (plugins: Plugin[]) => Promise<void>;
};

export const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

type ThemeProviderProps = {
  children: ReactNode;
};

export const defaultThemeConfig: ThemeConfig = {
  colors: defaultColors,
  defaultColors: undefined,
  termsAndConditionsHtml: '',
  termsAndConditionsLatestUpdate: '',
  privacyPolicyHtml: '',
  privacyPolicyLatestUpdate: '',
  notificationBannerHtml: '',
  initialBbox: [6.6272658, 35.2889616, 18.7844746, 47.0921462],
  plugins: [],
  daiConfig: {
    isEnabled: false,
    defaultValue: false,
  },
  exportLimits: {
    maxAreaM2: null,
    maxObservations: null,
    maxRasterLayers: null,
    exemptAdmins: false,
    exportRequiresSignIn: false,
  },
};

export const ThemeProvider: React.FC<ThemeProviderProps> = ({ children }) => {
  const { t } = useTranslation('admin');
  const { showNotification } = useNotifications();
  const {
    isLoading: isLoadingThemeConfig,
    isError: isThemeConfigError,
    config: themeConfig,
    saveConfig,
  } = useConfig<ThemeConfig>('theme', defaultThemeConfig);

  // Every theme save: a refused one is reported here, then rethrown so the caller shows no success
  const save = async (changes: Partial<ThemeConfig>) => {
    try {
      await saveConfig({ ...themeConfig, ...changes });
    } catch (error) {
      if (isConfigSaveRefusal(error)) {
        const key = error instanceof ConfigNotWritableError ? 'not_writable' : 'not_loaded';
        showNotification({
          id: `themeSaveRefused-${key}`,
          title: t(`settings_save.${key}.title`),
          message: t(`settings_save.${key}.message`),
          type: 'error',
        });
      }
      throw error;
    }
  };

  const saveColors = async (colors: ThemeColors) => {
    await save({ colors });
  };

  const saveDefaultColors = async (defaultColors: ThemeColors) => {
    await save({ defaultColors });
  };

  const saveMapSettings = async (initialBbox: number[], daiConfig: DaiConfig) => {
    await save({ initialBbox: initialBbox as ThemeConfig['initialBbox'], daiConfig });

    showNotification({
      id: 'saveMapSettingsSuccess',
      title: t('map_settings.notification.title'),
      message: t('map_settings.notification.message'),
      type: 'success',
    });
  };

  const saveTermsAndConditions = async (termsAndConditionsHtml: string) => {
    const latestUpdate = new Date().toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

    await save({ termsAndConditionsHtml, termsAndConditionsLatestUpdate: latestUpdate });

    showNotification({
      id: 'saveTermsAndConditionsSuccess',
      title: t('terms_and_conditions.notification.title'),
      message: t('terms_and_conditions.notification.message'),
      type: 'success',
    });
  };

  const savePrivacyPolicy = async (privacyPolicyHtml: string) => {
    const latestUpdate = new Date().toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

    await save({ privacyPolicyHtml, privacyPolicyLatestUpdate: latestUpdate });

    showNotification({
      id: 'savePrivacyPolicySuccess',
      title: t('privacy_policy.notification.title'),
      message: t('privacy_policy.notification.message'),
      type: 'success',
    });
  };

  const saveNotificationBanner = async (notificationBannerHtml: string) => {
    await save({ notificationBannerHtml });

    showNotification({
      id: 'saveNotificationBannerSuccess',
      title: t('notification_banner.notification.title'),
      message: t('notification_banner.notification.message'),
      type: 'success',
    });
  };

  const saveExportLimits = async (exportLimits: ExportLimits) => {
    await save({ exportLimits });

    showNotification({
      id: 'saveExportLimitsSuccess',
      title: t('export_settings.notification.title'),
      message: t('export_settings.notification.message'),
      type: 'success',
    });
  };

  // The other kinds' switches stay as they are
  const saveMoreDataRequestsEnabled = async (isEnabled: boolean) => {
    const userRequests: UserRequestSwitches = { ...themeConfig?.userRequests, moreData: isEnabled };
    await save({ userRequests });

    showNotification({
      id: 'saveMoreDataRequestsEnabledSuccess',
      title: t('user_requests.additional_data.toggle.saved_title'),
      message: t(
        isEnabled ? 'user_requests.additional_data.toggle.saved_on_message' : 'user_requests.additional_data.toggle.saved_off_message',
      ),
      type: 'success',
    });
  };

  // The caller reports the outcome, which differs by change
  const savePlugins = async (plugins: Plugin[]) => {
    await save({ plugins });
  };

  const [logo, setLogo] = useState<string | null>(null);

  // notFoundAsNull resolves a missing logo (404) to null, so isLogoError only flags real failures.
  const {
    data: logoResponse,
    isLoading: isLogoLoading,
    isError: isLogoError,
  } = useApiQuery<Blob | MediaSource>({
    endpoint: `/${REST_END_POINTS.LOGO}`,
    method: 'GET',
    queryKey: [`${REST_END_POINTS.LOGO}`],
    enabled: true,
    showErrorNotification: false,
    notFoundAsNull: true,
    retry: false,
    isBlobResponse: true,
    authenticate: false,
  });

  useEffect(() => {
    if (isLoadingThemeConfig || !themeConfig) return;

    const root = document.documentElement;
    Object.entries(themeConfig.colors).forEach(([key, value]) => {
      root.style.setProperty(`--color-${key}`, value);
    });
  }, [isLoadingThemeConfig, themeConfig]);

  useEffect(() => {
    if (isLogoLoading || !logoResponse) return;

    const url = URL.createObjectURL(logoResponse);

    setLogo(url || null);
  }, [logoResponse, isLogoLoading]);

  return (
    <ThemeContext.Provider
      value={{
        themeConfig: themeConfig!,
        logo,
        saveColors,
        saveDefaultColors,
        saveMapSettings,
        saveTermsAndConditions,
        savePrivacyPolicy,
        saveNotificationBanner,
        saveExportLimits,
        saveMoreDataRequestsEnabled,
        savePlugins,
        setLogo,
        isLogoLoading,
        isLogoError,
        isLoadingThemeConfig,
        isThemeConfigError,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
};
