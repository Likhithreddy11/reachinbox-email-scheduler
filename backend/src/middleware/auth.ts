import { Request, Response, NextFunction } from 'express';
import { getPrisma } from '../db/prisma';
import { timingSafeEqualStrings } from '../utils/crypto';
import { AppError } from '../utils/errors';

export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = req.session?.userId;
    if (!userId) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required.');
    }

    const prisma = getPrisma();
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        googleId: true,
        name: true,
        email: true,
        avatarUrl: true,
      },
    });

    if (!user) {
      req.session.destroy(() => {});
      throw new AppError(401, 'SESSION_INVALID', 'Session user no longer exists.');
    }

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireCsrf(req: Request, _res: Response, next: NextFunction): void {
  const sessionToken = req.session?.csrfToken;
  const headerToken = req.header('x-csrf-token');

  if (!sessionToken || !headerToken || !timingSafeEqualStrings(sessionToken, headerToken)) {
    return next(new AppError(403, 'CSRF_INVALID', 'Invalid or missing CSRF token.'));
  }

  next();
}
