import { OAuth2Client } from 'google-auth-library';
import { getEnv, getConfiguredEtherealSenders } from '../config/env';
import { getPrisma } from '../db/prisma';
import { generateRandomToken, sha256Base64Url } from '../utils/crypto';
import { AppError } from '../utils/errors';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

export interface GoogleAuthorizationUrlResult {
  url: string;
  state: string;
  codeVerifier: string;
}

export function buildGoogleAuthorizationUrl(): GoogleAuthorizationUrlResult {
  const env = getEnv();
  const state = generateRandomToken(32);
  const codeVerifier = generateRandomToken(32);
  const codeChallenge = sha256Base64Url(codeVerifier);

  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_CALLBACK_URL,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    access_type: 'online',
    prompt: 'select_account',
  });

  return {
    url: `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`,
    state,
    codeVerifier,
  };
}

export interface VerifiedGoogleProfile {
  googleId: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

export async function exchangeGoogleCodeAndVerify(
  code: string,
  codeVerifier: string,
): Promise<VerifiedGoogleProfile> {
  const env = getEnv();

  const body = new URLSearchParams({
    code,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: env.GOOGLE_CALLBACK_URL,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  });

  const tokenResponse = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!tokenResponse.ok) {
    throw new AppError(401, 'OAUTH_TOKEN_EXCHANGE_FAILED', 'Failed to exchange Google OAuth code.');
  }

  const tokenJson = (await tokenResponse.json()) as { id_token?: string };
  if (!tokenJson.id_token) {
    throw new AppError(401, 'OAUTH_MISSING_ID_TOKEN', 'Google OAuth response lacked an ID token.');
  }

  const oauthClient = new OAuth2Client(env.GOOGLE_CLIENT_ID);
  const ticket = await oauthClient.verifyIdToken({
    idToken: tokenJson.id_token,
    audience: env.GOOGLE_CLIENT_ID,
  });

  const payload = ticket.getPayload();
  if (!payload || !payload.sub || !payload.email) {
    throw new AppError(401, 'OAUTH_INVALID_PROFILE', 'Google ID token payload is incomplete.');
  }

  if (payload.email_verified === false) {
    throw new AppError(403, 'OAUTH_EMAIL_UNVERIFIED', 'Google account email must be verified.');
  }

  return {
    googleId: payload.sub,
    email: payload.email.toLowerCase(),
    name: payload.name?.trim() || payload.email,
    avatarUrl: payload.picture ?? null,
  };
}

export async function upsertUserAndDefaultSenders(profile: VerifiedGoogleProfile) {
  const prisma = getPrisma();
  const env = getEnv();

  const user = await prisma.user.upsert({
    where: { googleId: profile.googleId },
    update: {
      email: profile.email,
      name: profile.name,
      avatarUrl: profile.avatarUrl,
    },
    create: {
      googleId: profile.googleId,
      email: profile.email,
      name: profile.name,
      avatarUrl: profile.avatarUrl,
    },
  });

  // Automatically sync configured server-side Ethereal senders for this user
  const configuredSenders = getConfiguredEtherealSenders(env);
  for (const sender of configuredSenders) {
    await prisma.sender.upsert({
      where: {
        userId_email: {
          userId: user.id,
          email: sender.email.toLowerCase(),
        },
      },
      update: {
        name: sender.name,
        credentialRef: sender.credentialRef,
        smtpHost: sender.host,
        smtpPort: sender.port,
        smtpSecure: sender.secure,
        isActive: true,
      },
      create: {
        userId: user.id,
        name: sender.name,
        email: sender.email.toLowerCase(),
        credentialRef: sender.credentialRef,
        smtpHost: sender.host,
        smtpPort: sender.port,
        smtpSecure: sender.secure,
        isActive: true,
      },
    });
  }

  return user;
}
