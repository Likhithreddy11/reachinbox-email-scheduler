import { Request, Response, NextFunction } from 'express';
import {
  buildGoogleAuthorizationUrl,
  exchangeGoogleCodeAndVerify,
  upsertUserAndDefaultSenders,
} from '../auth/googleOAuth';
import { getEnv, getFrontendBaseUrl, getSessionCookieOptions } from '../config/env';
import { generateRandomToken, timingSafeEqualStrings } from '../utils/crypto';
import { AppError } from '../utils/errors';

export function startGoogleAuth(_req: Request, res: Response, next: NextFunction): void {
  try {
    const { url, state, codeVerifier } = buildGoogleAuthorizationUrl();
    _req.session.oauthState = state;
    _req.session.oauthCodeVerifier = codeVerifier;
    _req.session.save((err) => {
      if (err) return next(err);
      res.redirect(url);
    });
  } catch (err) {
    next(err);
  }
}

export async function handleGoogleCallback(
  req: Request,
  res: Response,
  _next: NextFunction,
): Promise<void> {
  const env = getEnv();
  const frontendUrl = getFrontendBaseUrl(env);
  const redirectWithError = (code: string) => {
    res.redirect(`${frontendUrl}/login?error=${encodeURIComponent(code)}`);
  };

  try {
    if (req.query.error) {
      return redirectWithError('oauth_denied');
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const expectedState = req.session.oauthState;
    const codeVerifier = req.session.oauthCodeVerifier;

    // Consume one-time OAuth state immediately
    delete req.session.oauthState;
    delete req.session.oauthCodeVerifier;

    if (!code || !state || !expectedState || !codeVerifier) {
      return redirectWithError('oauth_state_missing');
    }

    if (!timingSafeEqualStrings(state, expectedState)) {
      return redirectWithError('oauth_state_mismatch');
    }

    const profile = await exchangeGoogleCodeAndVerify(code, codeVerifier);
    const user = await upsertUserAndDefaultSenders(profile);

    // Regenerate session ID to prevent session fixation attacks
    await new Promise<void>((resolve, reject) => {
      req.session.regenerate((err) => (err ? reject(err) : resolve()));
    });

    req.session.userId = user.id;
    req.session.csrfToken = generateRandomToken(32);

    await new Promise<void>((resolve, reject) => {
      req.session.save((err) => (err ? reject(err) : resolve()));
    });

    res.redirect(`${frontendUrl}/dashboard`);
  } catch (err) {
    const code = err instanceof AppError ? err.code.toLowerCase() : 'oauth_failed';
    redirectWithError(code);
  }
}

export function getMe(req: Request, res: Response, next: NextFunction): void {
  try {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required.');
    }
    if (!req.session.csrfToken) {
      req.session.csrfToken = generateRandomToken(32);
    }
    res.json({
      success: true,
      data: {
        user: req.user,
        csrfToken: req.session.csrfToken,
      },
    });
  } catch (err) {
    next(err);
  }
}

export function logout(req: Request, res: Response, next: NextFunction): void {
  const env = getEnv();
  req.session.destroy((err) => {
    if (err) return next(err);
    const { httpOnly, sameSite, secure, path } = getSessionCookieOptions(env);
    res.clearCookie(env.SESSION_COOKIE_NAME, {
      httpOnly,
      sameSite,
      secure,
      path,
    });
    res.json({
      success: true,
      data: { loggedOut: true },
    });
  });
}
