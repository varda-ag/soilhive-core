import { JwtPayload } from 'jsonwebtoken';

export interface Token extends JwtPayload {
  sub: string; // Making it mandatory
  raw: string;
  scope: string;
  email?: string;
  client_id?: string;
  gty?: string; // OAuth grant type (optional)
  isSuperAdmin: boolean;
  isDataAdmin: boolean;
  isInternalRequest: boolean;
  pluginId?: string; // Set by the token validator on a Plugin token only, never read from the claims
  signInEmail?: string | undefined; // The token validator sets it from sign_in_emails, never from a claim (docs/adr/0086)
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}
