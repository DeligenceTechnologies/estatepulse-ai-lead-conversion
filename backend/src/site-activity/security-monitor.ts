import type { NextFunction, Request, Response } from 'express';
import type { SecurityEventKind } from '@prisma/client';
import type { SiteActivityRecorder } from './site-activity.recorder';

/** Paths nothing of ours serves and that scanners try on every server they find. */
const PROBE =
  /(^|\/)\.(env|git|svn|hg|aws|ssh|docker|htaccess|htpasswd|ds_store|vscode|idea|npmrc)(\/|$|\.|~)|wp-(admin|login|content|includes|config|json)|xmlrpc\.php|phpmyadmin|pma\/|adminer|\.(php|asp|aspx|jsp|cgi|pl)(\/|$|\?)|\/cgi-bin\/|\/actuator(\/|$)|\/server-status|\/etc\/(passwd|shadow)|\.\.\/|\.\.%2f|%2e%2e|\/boaform|\/hnap1|\/owa\/|\/solr\/|\/vendor\/phpunit|\/telescope|\/_profiler|\/debug\/|\/config\.json$|\/backup|\.sql(\.gz)?$|\.bak$/i;

/** Where other services call us; a 401 or 403 there is a webhook whose signature did not check out. */
const INBOUND = /^(\/api)?\/(webhooks\/|tools\/|calendar\/webhooks\/|billing\/webhook|slack\/(events|interactions|commands))/;

const cut = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** What, if anything, a finished request says about someone misusing the service. */
export function classify(method: string, path: string, url: string, status: number): SecurityEventKind | null {
  if (PROBE.test(url)) return 'probe';
  const post = method === 'POST';
  if (post && path === '/api/auth/login') {
    if (status === 401) return 'login_failed';
    if (status === 429) return 'login_blocked';
    return null;
  }
  if (post && path === '/api/auth/forgot-password' && status < 500) return 'password_reset';
  if (status === 429) return 'rate_limited';
  if (status === 403 && path.startsWith('/api/admin')) return 'admin_denied';
  if ((status === 401 || status === 403) && INBOUND.test(path)) return 'bad_signature';
  return null;
}

/**
 * Express middleware that watches each response's status and hands anything suspicious to the
 * recorder. It reads the request only after the response is sent, changes nothing, and never throws:
 * every route works exactly as before.
 */
export function securityMonitor(recorder: SiteActivityRecorder) {
  return (req: Request, res: Response, next: NextFunction) => {
    res.once('finish', () => {
      try {
        const path = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
        const kind = classify(req.method, path, req.originalUrl ?? req.url, res.statusCode);
        if (!kind) return;
        const body = req.body as { email?: unknown } | undefined;
        const withEmail = kind === 'login_failed' || kind === 'login_blocked' || kind === 'password_reset';
        recorder.security({
          kind,
          ip: cut(req.ip, 64),
          method: req.method.slice(0, 8),
          path: (kind === 'probe' ? req.originalUrl : path).slice(0, 255),
          status: res.statusCode,
          email: withEmail ? (cut(body?.email, 255)?.toLowerCase() ?? null) : null,
          userAgent: cut(req.get('user-agent'), 512),
        });
      } catch {
        // Bookkeeping never breaks a request.
      }
    });
    next();
  };
}
