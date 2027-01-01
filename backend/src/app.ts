import crypto from 'crypto';
import express, { Express, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import session from 'express-session';
import rateLimit from 'express-rate-limit';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { PrismaClient } from '@prisma/client';
import { getEnv, getAllowedOrigins, getSessionCookieOptions } from './config/env';
import { logger } from './config/logger';
import { PostgresSessionStore } from './auth/sessionStore';
import { createAuthRouter } from './api/auth.routes';
import { createEmailRouter } from './api/email.routes';
import { buildOpenApiSpec } from './api/openapi';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { EmailService } from './services/emailService';
import { OutboxDispatcher } from './queue/outboxDispatcher';

export interface CreateAppOptions {
  prisma: PrismaClient;
  outboxDispatcher: OutboxDispatcher;
  checkReady: () => Promise<{ postgres: boolean; redis: boolean }>;
  sessionStore?: session.Store;
  disableRateLimit?: boolean;
}

export function createApp(options: CreateAppOptions): Express {
  const env = getEnv();
  const app = express();

  if (env.TRUST_PROXY > 0) {
    app.set('trust proxy', env.TRUST_PROXY);
  }

  // Assign deterministic correlation request ID
  app.use((req: Request, res: Response, next) => {
    const incoming = req.header('x-request-id');
    const requestId =
      incoming && /^[a-zA-Z0-9._-]{1,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    next();
  });

  // Security headers (cross-origin CORP required for separate Render static frontend & API subdomains)
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // Restricted CORS
  const allowedOrigins = getAllowedOrigins(env);
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes(origin)) return callback(null, true);
        return callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'Idempotency-Key', 'X-Request-Id'],
    }),
  );

  // Structured request logging (skips noisy health checks)
  if (env.NODE_ENV !== 'test') {
    app.use(
      pinoHttp({
        logger,
        genReqId: (req) => (req as Request).requestId ?? crypto.randomUUID(),
        autoLogging: {
          ignore: (req) => req.url === '/api/health' || req.url === '/api/ready',
        },
      }),
    );
  }

  // Abuse protection rate limit on API routes
  if (!options.disableRateLimit) {
    app.use(
      '/api/',
      rateLimit({
        windowMs: 60 * 1000,
        limit: 180,
        standardHeaders: true,
        legacyHeaders: false,
        message: {
          success: false,
          error: {
            code: 'TOO_MANY_REQUESTS',
            message: 'Too many requests. Please slow down and try again shortly.',
          },
        },
      }),
    );
  }

  // Body & cookie parsing with safe size limits
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));
  app.use(cookieParser());

  // Persistent session store in PostgreSQL
  const sessionStore =
    options.sessionStore ?? new PostgresSessionStore(options.prisma, env.SESSION_TTL_MS);

  app.use(
    session({
      name: env.SESSION_COOKIE_NAME,
      secret: env.SESSION_SECRET,
      store: sessionStore,
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: getSessionCookieOptions(env),
    }),
  );

  // Root metadata endpoint (unauthenticated)
  app.get('/', (_req: Request, res: Response) => {
    res.json({
      success: true,
      data: {
        service: 'reachinbox-api',
        status: 'ok',
        health: '/api/health',
        ready: '/api/ready',
        docs: '/api/docs',
      },
    });
  });

  // Health & readiness endpoints (unauthenticated)
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      success: true,
      data: {
        status: 'ok',
        service: 'reachinbox-api',
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      },
    });
  });

  app.get('/api/ready', async (_req: Request, res: Response) => {
    const checks = await options.checkReady();
    const ready = checks.postgres && checks.redis;
    res.status(ready ? 200 : 503).json({
      success: ready,
      data: {
        status: ready ? 'ready' : 'not_ready',
        checks,
        timestamp: new Date().toISOString(),
      },
    });
  });

  // OpenAPI / Swagger docs
  const openApiServerUrl = env.API_PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL;
  const openApiSpec = buildOpenApiSpec(openApiServerUrl);
  app.get('/api/docs/openapi.json', (_req: Request, res: Response) => {
    res.json(openApiSpec);
  });
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  // Feature routers
  const emailService = new EmailService(options.prisma, options.outboxDispatcher);
  app.use('/api/auth', createAuthRouter());
  app.use('/api', createEmailRouter(emailService));

  // 404 & centralized error handlers
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
