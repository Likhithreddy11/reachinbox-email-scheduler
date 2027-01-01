import { Request, Response, NextFunction } from 'express';
import { EmailService } from '../services/emailService';
import {
  listEmailsQuerySchema,
  scheduleEmailSchema,
  uuidParamSchema,
} from '../validators/email.validators';

export function createEmailController(emailService: EmailService) {
  return {
    async listSenders(req: Request, res: Response, next: NextFunction) {
      try {
        const senders = await emailService.listSenders(req.user!.id);
        res.json({ success: true, data: { senders } });
      } catch (err) {
        next(err);
      }
    },

    async scheduleCampaign(req: Request, res: Response, next: NextFunction) {
      try {
        const input = scheduleEmailSchema.parse(req.body);
        const headerKey = req.header('idempotency-key');
        const result = await emailService.scheduleCampaign(req.user!.id, input, headerKey);
        res.status(result.idempotentReplay ? 200 : 202).json({
          success: true,
          data: result,
        });
      } catch (err) {
        next(err);
      }
    },

    async listScheduled(req: Request, res: Response, next: NextFunction) {
      try {
        const query = listEmailsQuerySchema.parse(req.query);
        const result = await emailService.listEmails(req.user!.id, 'scheduled', query);
        res.json({ success: true, data: result });
      } catch (err) {
        next(err);
      }
    },

    async listSent(req: Request, res: Response, next: NextFunction) {
      try {
        const query = listEmailsQuerySchema.parse(req.query);
        const result = await emailService.listEmails(req.user!.id, 'sent', query);
        res.json({ success: true, data: result });
      } catch (err) {
        next(err);
      }
    },

    async getEmailById(req: Request, res: Response, next: NextFunction) {
      try {
        const { id } = uuidParamSchema.parse(req.params);
        const email = await emailService.getEmailById(req.user!.id, id);
        res.json({ success: true, data: { email } });
      } catch (err) {
        next(err);
      }
    },

    async getCampaignById(req: Request, res: Response, next: NextFunction) {
      try {
        const { id } = uuidParamSchema.parse(req.params);
        const campaign = await emailService.getCampaignById(req.user!.id, id);
        res.json({ success: true, data: { campaign } });
      } catch (err) {
        next(err);
      }
    },

    async getDashboardStats(req: Request, res: Response, next: NextFunction) {
      try {
        const stats = await emailService.getDashboardStats(req.user!.id);
        res.json({ success: true, data: { stats } });
      } catch (err) {
        next(err);
      }
    },
  };
}
