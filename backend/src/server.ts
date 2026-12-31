import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import helmet from 'helmet';

import { AppModule } from './app.module';
import { securityMonitor } from './site-activity/security-monitor';
import { RedisService } from './common/service/redis.service';
import { attachTelemetry, requestStats } from './common/service/system-telemetry';
import { SiteActivityRecorder } from './site-activity/site-activity.recorder';
import { ROOT_ROUTES } from './root-routes';
import { AppError } from './common/errors/app-error';
import { SIGNUP_CLAIM_PER_MINUTE, isSignupClaim } from './common/http/auth-rate-limit';
import { makeRateLimitKey } from './common/http/rate-limit-key';

/** Provider deliveries (Telnyx, calendars, booking tools, Stripe) get their own generous per-IP bucket. */
const INBOUND_PREFIXES = ['/webhooks/', '/tools/', '/calendar/webhooks/', '/billing/webhook'];

/** Every route the app's own frontend calls lives under this, in development and production alike. */
const API_PREFIX = '/api';

const SHUTDOWN_GRACE_MS = 10_000;

function exitIfShutdownHangs(): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      setTimeout(() => {
        console.error(`Shutdown on ${signal} took over ${SHUTDOWN_GRACE_MS / 1000}s; exiting without waiting.`);
        process.exit(1);
      }, SHUTDOWN_GRACE_MS).unref();
    });
  }
}

async function bootstrap() {
  exitIfShutdownHangs();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  app.setGlobalPrefix(API_PREFIX, { exclude: ROOT_ROUTES });

  const config = app.get(ConfigService);
  const port = config.get<number>('PORT', 4000);
  const testing = config.get<string>('NODE_ENV') === 'test';
  const rateLimitKey = makeRateLimitKey(config.getOrThrow<string>('JWT_ACCESS_SECRET'));

  // X-Forwarded-For is a header anyone can write, so it is read only from hops we run:
  // TRUST_PROXY names them by address, subnet or keyword ('loopback' for a proxy on this
  // box). Unset, nothing is in front and the socket's own address is the client — which is
  // what rate limits are counted per, so a spoofed header cannot buy a fresh bucket.
  app.set('trust proxy', config.get<string>('TRUST_PROXY')?.trim() || false);
  app.disable('x-powered-by');
  // First, so it also sees what the rate limits below turn away. It only reads each finished response.
  // Request counts, errors and timings for the admin console's System status, and this process's heartbeat.
  attachTelemetry(app.get(RedisService).client, config.get<string>('QUEUE_PREFIX') || undefined);
  app.use(requestStats());
  app.use(securityMonitor(app.get(SiteActivityRecorder)));
  app.use(helmet());
  app.useBodyParser('json', { limit: '1mb' });
  app.enableShutdownHooks();

  const limited = (message: string) => (_req: Request, _res: Response, next: NextFunction) =>
    next(new AppError('RATE_LIMITED', message));
  const inbound = (path: string) => INBOUND_PREFIXES.some((prefix) => path.startsWith(prefix));

  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: testing ? Number.MAX_SAFE_INTEGER : 600,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
      skip: (req) => !inbound(req.path),
      handler: limited('Too many deliveries, please retry shortly'),
    }),
  );
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: testing ? Number.MAX_SAFE_INTEGER : 240,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => rateLimitKey(req, 's'),
      skip: (req) => inbound(req.path) || req.path === `${API_PREFIX}/v1/events`,
      handler: limited('Too many requests, please try again later'),
    }),
  );
  app.use(
    `${API_PREFIX}/auth`,
    rateLimit({
      windowMs: 15 * 60_000,
      limit: testing ? Number.MAX_SAFE_INTEGER : 50,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
      // The sign-up tab's poll has its own limit below; every other POST (login, sign-up, passwords) counts here as before.
      skip: (req) => req.method !== 'POST' || isSignupClaim(req),
      handler: limited('Too many sign-in attempts, please try again later'),
    }),
  );
  app.use(
    `${API_PREFIX}/auth`,
    rateLimit({
      windowMs: 60_000,
      limit: testing ? Number.MAX_SAFE_INTEGER : SIGNUP_CLAIM_PER_MINUTE,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
      skip: (req) => !isSignupClaim(req),
      handler: limited('This page is checking too often. It will try again by itself in a minute.'),
    }),
  );

  // The website's Contact us form is open to anyone: a few messages per address
  // in 15 minutes is plenty for a person and stops a script from filling the table.
  app.use(
    `${API_PREFIX}/contact`,
    rateLimit({
      windowMs: 15 * 60_000,
      limit: testing ? Number.MAX_SAFE_INTEGER : 5,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
      skip: (req) => req.method !== 'POST',
      handler: limited('Too many messages from here. Please try again in a few minutes, or email us.'),
    }),
  );

  // The website's page-view tracker: one per page a person opens. Far more than a person needs, far
  // less than a script filling the table would want.
  app.use(
    `${API_PREFIX}/site`,
    rateLimit({
      windowMs: 60_000,
      limit: testing ? Number.MAX_SAFE_INTEGER : 60,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
      skip: (req) => req.method !== 'POST' || req.path === '/ping',
      handler: limited('Too many page views'),
    }),
  );
  // Its heartbeat: two a minute per open tab. An office behind one address may have many tabs open.
  app.use(
    `${API_PREFIX}/site/ping`,
    rateLimit({
      windowMs: 60_000,
      limit: testing ? Number.MAX_SAFE_INTEGER : 300,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
      skip: (req) => req.method !== 'POST',
      handler: limited('Too many pings'),
    }),
  );

  // Billing writes open Stripe sessions and change subscriptions: a tighter
  // bucket per session (or address) than the general one.
  app.use(
    `${API_PREFIX}/billing`,
    rateLimit({
      windowMs: 10 * 60_000,
      limit: testing ? Number.MAX_SAFE_INTEGER : 30,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => rateLimitKey(req, 'b'),
      skip: (req) => req.method !== 'POST',
      handler: limited('Too many billing requests, please try again in a few minutes'),
    }),
  );

  // Integration writes open Nango connect sessions, queue syncs and call providers:
  // their own bucket per session, so one tab cannot burn the provider's rate limit.
  app.use(
    `${API_PREFIX}/integrations`,
    rateLimit({
      windowMs: 10 * 60_000,
      limit: testing ? Number.MAX_SAFE_INTEGER : 60,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => rateLimitKey(req, 'n'),
      skip: (req) => req.method === 'GET',
      handler: limited('Too many integration requests, please try again in a few minutes'),
    }),
  );

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.use(cookieParser());

    const corsOrigins = (config.get<string>('CORS_ORIGINS') ?? '')
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean);

    app.enableCors({
        origin: corsOrigins,
        credentials: true,
        methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: [
            'Content-Type',
            'Authorization',
            'X-Api-Key',
            'X-Request-Id',
            // "View as: Agent" in the profile menu (rolesInView): the app sends it on every request while that view is on.
            'X-View-As',
        ],
    });

  await app.listen(port);
  console.log(`Server running on http://localhost:${port}`);
}

bootstrap();
