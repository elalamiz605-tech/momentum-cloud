// The Express application. `createApp({ db })` keeps it testable with any database.
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { authRoutes } from './routes/auth.js';
import { mailer as defaultMailer } from './mailer.js';
import { billingRoutes, webhookHandler } from './billing.js';
import { errorRoutes } from './routes/errors.js';
import { meRoutes } from './routes/me.js';
import { dataRoutes } from './routes/data.js';
import { pushRoutes } from './routes/push.js';
import { buddyRoutes } from './routes/buddies.js';
import { groupRoutes } from './routes/groups.js';
import { coachRoutes, coachEnabled } from './routes/coach.js';
import { notFound, errorHandler } from './middleware/errors.js';

export function createApp({ db, send, fetchImpl, mailer = defaultMailer }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind Render / Fly: real client IP for rate limiting
  app.use(helmet());
  app.use(cors({
    origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86400,
  }));
  // Stripe signs the exact bytes it sends: this route must read the body raw, before express.json().
  app.post('/billing/webhook', express.raw({ type: '*/*', limit: '1mb' }), webhookHandler(db));
  app.use(express.json({ limit: config.maxStateBytes }));

  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false, skip: () => config.isTest || process.env.NODE_ENV === 'test' });

  app.get('/health', async (req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ ok: true, db: db.kind, time: new Date().toISOString(), push: true, coach: coachEnabled() });
    } catch (_) { res.status(503).json({ ok: false }); }
  });
  app.use('/auth', authLimiter, authRoutes(db, { mailer }));
  app.use('/me', meRoutes(db));
  app.use('/data', dataRoutes(db));
  app.use('/push', pushRoutes(db, { send }));
  app.use('/buddies', buddyRoutes(db));
  app.use('/groups', groupRoutes(db));
  app.use('/coach', coachRoutes(db, { fetchImpl }));
  app.use('/errors', errorRoutes(db));
  app.use('/billing', billingRoutes(db, { fetchImpl: fetchImpl || undefined }));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
