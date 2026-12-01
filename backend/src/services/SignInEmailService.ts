import { StatusCodes } from 'http-status-codes';
import { RequestData } from '../interfaces/RequestData';
import { verifyIdTokenEmail } from '../middlewares/tokenValidator';
import { AuthModes } from '../types/enums';
import { emailClaim, isMachineCaller, personEmail, requireSub } from '../utils/auth';
import { ErrorResponse } from '../utils/error';
import { log } from '../utils/logger';
import ConfigService from './ConfigService';

export interface Me {
  /** The caller's email, which is also their Subject, or null when they have none. */
  email: string | null;
}

/** A person's Sign-in email (docs/adr/0086). */
export default class SignInEmailService {
  getMe = (requestData: RequestData): Me => ({ email: personEmail(requestData.token) ?? null });

  /** Records the email in the caller's id_token as their Sign-in email. */
  putMe = async (requestData: RequestData, idToken: string): Promise<Me> => {
    const token = requestData.token;
    if (ConfigService.getAuthConfig().authMode !== AuthModes.OIDC || !token || isMachineCaller(token) || token.isInternalRequest) {
      throw new ErrorResponse('Only a person signed in with the identity provider has a Sign-in email', StatusCodes.FORBIDDEN);
    }
    const sub = requireSub(requestData);
    const email = await verifyIdTokenEmail(idToken, sub);
    // Writes only when the email changes, so a renew costs nothing
    await requestData.entityManager.query(
      `INSERT INTO ${process.env.POSTGRES_SCHEMA}.sign_in_emails AS s (sub, email) VALUES ($1, $2)
       ON CONFLICT (sub) DO UPDATE SET email = EXCLUDED.email, updated_at = now()
       WHERE s.email IS DISTINCT FROM EXCLUDED.email`,
      [sub, email ?? null],
    );
    const claim = emailClaim(token);
    if (claim && claim !== email) {
      // If the identity provider drops the claim, this person's Subject changes. Keep emails out of the log.
      log.warn('The access token email differs from the Sign-in email', { sub, sign_in_email: email ? 'different' : 'none' });
    }
    token.signInEmail = email;
    return this.getMe(requestData);
  };
}
