import type { NextFunction, Request, Response } from 'express';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
  keyGenerator: (req: Request) => string;
  message?: string;
  maxBuckets?: number;
  now?: () => number;
}

interface Bucket {
  count: number;
  resetAtMs: number;
}

export function getClientIp(req: Request): string {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return ip.trim() || 'unknown';
}

export function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.floor(parsed);
}

export function createRateLimitMiddleware(options: RateLimitOptions) {
  const windowMs = Math.max(1000, Math.floor(options.windowMs));
  const max = Math.max(1, Math.floor(options.max));
  const maxBuckets = options.maxBuckets ?? 10_000;
  const now = options.now ?? (() => Date.now());
  const message =
    options.message ??
    'Has superado el límite temporal de solicitudes. Inténtalo de nuevo en unos segundos.';

  const buckets = new Map<string, Bucket>();

  function pruneExpired(currentMs: number): void {
    for (const [k, bucket] of buckets) {
      if (bucket.resetAtMs <= currentMs) {
        buckets.delete(k);
      }
    }
    if (buckets.size > maxBuckets) {
      const overflow = buckets.size - maxBuckets;
      let removed = 0;
      for (const k of buckets.keys()) {
        buckets.delete(k);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  }

  const cleanupTimer = setInterval(() => {
    pruneExpired(now());
  }, Math.min(windowMs, 60_000));
  cleanupTimer.unref();

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
    const currentMs = now();
    if (buckets.size >= maxBuckets) {
      pruneExpired(currentMs);
    }

    const rawKey = options.keyGenerator(req);
    const key = `${options.keyPrefix}:${rawKey || 'anonymous'}`;
    let bucket = buckets.get(key);

    if (!bucket || bucket.resetAtMs <= currentMs) {
      bucket = { count: 0, resetAtMs: currentMs + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAtMs - currentMs) / 1000));

    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(retryAfterSeconds));

    if (bucket.count > max) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({ error: message });
      return;
    }

    next();
  };
}
