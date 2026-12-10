import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Request-level protections. Vaani has no accounts, so these keep a local instance safe from other websites
 * the user visits, and keep a shared instance from being used by strangers:
 *
 *  - Host allowlist: blocks DNS rebinding, where a hostile site re-points its own domain at 127.0.0.1 and
 *    then reads the API as "same origin".
 *  - Origin checks on writes and WebSockets: blocks cross-site request forgery (a hostile page submitting an
 *    upload form) and cross-site WebSocket hijacking (a hostile page opening the live socket).
 *  - Optional HTTP Basic auth (BASIC_AUTH=user:pass) for instances reachable by others.
 *  - Security headers with a strict Content-Security-Policy.
 *  - Per-IP rate limits for expensive actions.
 */
export interface SecurityOptions {
  /** Hostnames (no port) allowed in the Host header. "*" allows any. */
  allowedHosts: string[];
  /** Extra origins allowed to call the API cross-site, e.g. "https://app.example.com". */
  allowedOrigins: string[];
  /** "user:password", or empty for no auth. */
  basicAuth: string;
  /** Trust X-Forwarded-* from a reverse proxy (for client IPs and HTTPS detection). */
  trustProxy: boolean;
  rateLimits: RateLimits | false;
}

export interface RateLimits {
  /** Per IP, per minute. */
  uploads: number;
  ai: number;
  writes: number;
  liveSessions: number;
  /** Recordings open at the same time, per IP. */
  concurrentLive: number;
}

export const DEFAULT_RATE_LIMITS: RateLimits = { uploads: 10, ai: 20, writes: 120, liveSessions: 20, concurrentLive: 3 };

export const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];

/** "example.com:8080" -> "example.com"; "[::1]:8080" -> "[::1]". */
export function hostname(hostHeader: string | undefined): string {
  if (!hostHeader) return '';
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

export function hostAllowed(hostHeader: string | undefined, allowed: string[]): boolean {
  if (allowed.includes('*')) return true;
  const host = hostname(hostHeader);
  if (!host) return false;
  return allowed.some((a) => {
    const pattern = a.trim().toLowerCase();
    // ".example.com" allows any subdomain.
    return pattern.startsWith('.') ? host.endsWith(pattern) || host === pattern.slice(1) : host === pattern;
  });
}

/**
 * A request is cross-site when the browser says so (Sec-Fetch-Site) or its Origin is neither the host it was
 * sent to nor an allowed origin. No Origin at all means a non-browser client (curl, scripts), which CSRF cannot
 * forge, so it is allowed.
 */
export function crossSite(headers: IncomingMessage['headers'], allowedOrigins: string[]): boolean {
  const origin = headers.origin;
  if (origin && origin !== 'null') {
    if (allowedOrigins.includes(origin)) return false;
    try {
      return new URL(origin).host.toLowerCase() !== String(headers.host ?? '').toLowerCase();
    } catch {
      return true;
    }
  }
  if (origin === 'null') return true; // sandboxed iframes, file:// pages
  const site = headers['sec-fetch-site'];
  return site === 'cross-site';
}

/** Constant-time comparison of an Authorization header against "user:password". */
export function basicAuthOk(authorization: string | undefined, expected: string): boolean {
  if (!expected) return true;
  if (!authorization?.startsWith('Basic ')) return false;
  const given = Buffer.from(authorization.slice(6).trim(), 'base64');
  const wanted = Buffer.from(expected, 'utf8');
  // Compare equal-length buffers so the time taken does not reveal the length or the content.
  const a = Buffer.alloc(Math.max(given.length, wanted.length));
  const b = Buffer.alloc(a.length);
  given.copy(a);
  wanted.copy(b);
  return timingSafeEqual(a, b) && given.length === wanted.length;
}

/** Client IP: the socket address, or the first X-Forwarded-For entry when a trusted proxy is in front. */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/** Fixed-window counter per key. Small and dependency-free; fine for a single server process. */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs = 60_000,
  ) {}

  /** Returns 0 when allowed, otherwise the seconds until the window resets. */
  take(key: string, now = Date.now()): number {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      if (this.hits.size > 10_000) this.sweep(now);
      return 0;
    }
    if (entry.count >= this.max) return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    entry.count += 1;
    return 0;
  }

  private sweep(now: number): void {
    for (const [key, entry] of this.hits) if (entry.resetAt <= now) this.hits.delete(key);
  }
}

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Host allowlist, Basic auth and cross-site write protection for every HTTP request. */
export function requestGuard(opts: SecurityOptions): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!hostAllowed(req.headers.host, opts.allowedHosts)) {
      res.status(421).type('text/plain').send('This host name is not allowed. Add it to ALLOWED_HOSTS on the server.');
      return;
    }
    // Health checks stay open for load balancers and orchestrators; they reveal nothing.
    if (opts.basicAuth && req.path !== '/api/health' && !basicAuthOk(req.headers.authorization, opts.basicAuth)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Vaani", charset="UTF-8"');
      res.status(401).json({ error: 'Sign in required' });
      return;
    }
    if (STATE_CHANGING.has(req.method) && crossSite(req.headers, opts.allowedOrigins)) {
      res.status(403).json({ error: 'Cross-site requests are not allowed' });
      return;
    }
    next();
  };
}

/** Rate limit middleware for one bucket, keyed by client IP. */
export function limit(limiter: RateLimiter | null, trustProxy: boolean, what: string): RequestHandler {
  return (req, res, next) => {
    if (!limiter) return next();
    const wait = limiter.take(clientIp(req, trustProxy));
    if (!wait) return next();
    res.setHeader('Retry-After', String(wait));
    res.status(429).json({ error: `Too many ${what}. Try again in ${wait} s.` });
  };
}

/**
 * Security headers. The CSP allows only this origin (scripts, styles, fonts, the audio worklet, the live
 * WebSocket); inline style attributes are allowed because React sets a few (level meter, progress bar).
 */
export function securityHeaders(trustProxy: boolean): RequestHandler {
  return (req, res, next) => {
    const host = String(req.headers.host ?? '');
    const secure = req.secure || (trustProxy && req.headers['x-forwarded-proto'] === 'https');
    const ws = host ? ` ${secure ? 'wss' : 'ws'}://${host}` : '';
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "style-src-attr 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self'",
        `connect-src 'self'${ws}`,
        "media-src 'self' blob:",
        "worker-src 'self'",
        "manifest-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; '),
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  };
}
