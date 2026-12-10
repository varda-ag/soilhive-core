import type { Plugin } from './plugins';

export type ThemeColors = Record<string, string>;

export type DaiConfig = {
  isEnabled: boolean;
  defaultValue: boolean;
};

// Enforced by the backend export job (docs/adr/0055). null means not limited.
export type ExportLimits = {
  maxAreaM2: number | null;
  maxObservations: number | null;
  maxRasterLayers: number | null;
  exemptAdmins: boolean;
  // Not an Export Limit: the backend refuses an Export without a token at submission (docs/adr/0075)
  exportRequiresSignIn: boolean;
};

// Which kinds of User Request the backend takes besides access requests (backend ADR 0087). Each is
// off unless set to true. Only moreData has an Admin Portal toggle so far (SP-6096).
export type UserRequestSwitches = {
  moreData?: boolean;
  wrongData?: boolean;
  suggestion?: boolean;
};

export type ThemeConfig = {
  colors: ThemeColors;
  defaultColors: ThemeColors | undefined;
  termsAndConditionsHtml: string;
  termsAndConditionsLatestUpdate: string;
  privacyPolicyHtml: string;
  privacyPolicyLatestUpdate: string;
  notificationBannerHtml: string;
  initialBbox: [number, number, number, number];
  plugins: Plugin[];
  daiConfig: DaiConfig;
  exportLimits: ExportLimits;
  userRequests?: UserRequestSwitches;
};

export type ColorsConfigField = {
  name: string;
  tooltip?: boolean;
};

export type ColorsConfigSection = {
  name: string;
  fields: ColorsConfigField[];
  applyPrimary?: boolean;
  applySecondary?: boolean;
};
