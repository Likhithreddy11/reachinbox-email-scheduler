import { Router } from 'express';
import {
  getMe,
  handleGoogleCallback,
  logout,
  startGoogleAuth,
} from '../controllers/auth.controller';
import { requireAuth, requireCsrf } from '../middleware/auth';

export function createAuthRouter(): Router {
  const router = Router();

  router.get('/google', startGoogleAuth);
  router.get('/google/callback', handleGoogleCallback);
  router.get('/me', requireAuth, getMe);
  router.post('/logout', requireAuth, requireCsrf, logout);

  return router;
}
