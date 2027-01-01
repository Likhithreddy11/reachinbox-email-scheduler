import { Router } from 'express';
import { createEmailController } from '../controllers/email.controller';
import { requireAuth, requireCsrf } from '../middleware/auth';
import { EmailService } from '../services/emailService';

export function createEmailRouter(emailService: EmailService): Router {
  const router = Router();
  const controller = createEmailController(emailService);

  router.use(requireAuth);

  router.get('/senders', controller.listSenders);
  router.post('/emails/schedule', requireCsrf, controller.scheduleCampaign);
  router.get('/emails/scheduled', controller.listScheduled);
  router.get('/emails/sent', controller.listSent);
  router.get('/emails/:id', controller.getEmailById);
  router.get('/campaigns/:id', controller.getCampaignById);
  router.get('/dashboard/stats', controller.getDashboardStats);

  return router;
}
