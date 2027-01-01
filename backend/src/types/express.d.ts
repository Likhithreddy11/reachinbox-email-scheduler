export interface AuthenticatedUser {
  id: string;
  googleId: string;
  name: string;
  email: string;
  avatarUrl: string | null;
}

declare module 'express-session' {
  interface SessionData {
    userId?: string;
    csrfToken?: string;
    oauthState?: string;
    oauthCodeVerifier?: string;
  }
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      requestId?: string;
      id?: string;
    }
  }
}

export {};
