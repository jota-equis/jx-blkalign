import crypto, { type JsonWebKey, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextFunction, Request, Response } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const MAX_TOKEN_LENGTH = 8192;
const DEFAULT_CLOCK_SKEW_SECONDS = 60;
const MIN_CACHE_TTL_MS = 60_000;
const MAX_CACHE_TTL_MS = 3_600_000;
const DEFAULT_CACHE_TTL_MS = 300_000;
const MIN_REFRESH_INTERVAL_MS = 10_000;

export interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  emailVerified?: boolean;
}

export interface AuthenticatedRequest extends Request {
  auth?: VerifiedFirebaseUser;
}

export interface JwksResponse {
  keys: Array<JsonWebKey & { kid?: string; alg?: string; use?: string }>;
  maxAgeSeconds?: number;
}

export type JwksFetcher = () => Promise<JwksResponse>;

interface CachedJwks {
  keysByKid: Map<string, KeyObject>;
  expiresAtMs: number;
  fetchedAtMs: number;
}

export function resolveFirebaseProjectId(): string {
  const fromEnv = process.env.FIREBASE_PROJECT_ID?.trim();
  if (fromEnv) return fromEnv;

  try {
    const configPath = path.resolve(__dirname, '..', 'firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as { projectId?: unknown };
    if (typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
      return parsed.projectId.trim();
    }
  } catch {
    // Fall through to empty string (verifier will fail closed)
  }
  return '';
}

function parseMaxAgeSeconds(cacheControl: string | null): number | undefined {
  if (!cacheControl) return undefined;
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export async function fetchGoogleFirebaseJwks(): Promise<JwksResponse> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(FIREBASE_JWKS_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`JWKS_FETCH_HTTP_${res.status}`);
    }
    const body = (await res.json()) as { keys?: unknown };
    if (!Array.isArray(body?.keys)) {
      throw new Error('JWKS_INVALID_PAYLOAD');
    }
    return {
      keys: body.keys as JwksResponse['keys'],
      maxAgeSeconds: parseMaxAgeSeconds(res.headers.get('cache-control')),
    };
  } finally {
    clearTimeout(timeout);
  }
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  const buf = Buffer.from(segment, 'base64url');
  const parsed = JSON.parse(buf.toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('INVALID_JWT_SEGMENT');
  }
  return parsed as Record<string, unknown>;
}

export interface FirebaseTokenVerifierOptions {
  projectId: string;
  fetchJwks?: JwksFetcher;
  now?: () => number;
  clockSkewSeconds?: number;
}

export function createFirebaseTokenVerifier(options: FirebaseTokenVerifierOptions) {
  const projectId = options.projectId.trim();
  const fetchJwks = options.fetchJwks ?? fetchGoogleFirebaseJwks;
  const now = options.now ?? (() => Date.now());
  const clockSkewSeconds = options.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS;

  let cache: CachedJwks | null = null;
  let inFlightFetch: Promise<CachedJwks> | null = null;

  async function loadKeys(forceRefresh = false): Promise<CachedJwks> {
    const currentMs = now();
    if (!forceRefresh && cache && currentMs < cache.expiresAtMs) {
      return cache;
    }
    if (forceRefresh && cache && currentMs - cache.fetchedAtMs < MIN_REFRESH_INTERVAL_MS) {
      return cache;
    }
    if (inFlightFetch) {
      return inFlightFetch;
    }

    inFlightFetch = (async () => {
      const response = await fetchJwks();
      const keysByKid = new Map<string, KeyObject>();
      for (const jwk of response.keys) {
        if (!jwk || typeof jwk.kid !== 'string' || !jwk.kid) continue;
        if (jwk.kty !== 'RSA') continue;
        try {
          keysByKid.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
        } catch {
          // Ignore malformed key entries
        }
      }

      const rawTtlMs =
        typeof response.maxAgeSeconds === 'number'
          ? response.maxAgeSeconds * 1000
          : DEFAULT_CACHE_TTL_MS;
      const clampedTtlMs = Math.min(MAX_CACHE_TTL_MS, Math.max(MIN_CACHE_TTL_MS, rawTtlMs));
      const fetchedAtMs = now();

      const nextCache: CachedJwks = {
        keysByKid,
        fetchedAtMs,
        expiresAtMs: fetchedAtMs + clampedTtlMs,
      };
      cache = nextCache;
      return nextCache;
    })().finally(() => {
      inFlightFetch = null;
    });

    return inFlightFetch;
  }

  return async function verifyFirebaseIdToken(token: string): Promise<VerifiedFirebaseUser> {
    if (!projectId) {
      throw new Error('FIREBASE_PROJECT_ID_NOT_CONFIGURED');
    }
    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
      throw new Error('INVALID_TOKEN_FORMAT');
    }

    const parts = token.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      throw new Error('INVALID_TOKEN_FORMAT');
    }

    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = decodeBase64UrlJson(encodedHeader);
    const payload = decodeBase64UrlJson(encodedPayload);

    if (header.alg !== 'RS256') {
      throw new Error('UNSUPPORTED_JWT_ALG');
    }
    const kid = typeof header.kid === 'string' && header.kid.trim() ? header.kid : '';
    if (!kid) {
      throw new Error('MISSING_JWT_KID');
    }

    const nowSeconds = Math.floor(now() / 1000);

    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= nowSeconds) {
      throw new Error('TOKEN_EXPIRED');
    }
    if (
      typeof payload.iat !== 'number' ||
      !Number.isFinite(payload.iat) ||
      payload.iat > nowSeconds + clockSkewSeconds
    ) {
      throw new Error('INVALID_TOKEN_IAT');
    }
    if (
      payload.auth_time !== undefined &&
      (typeof payload.auth_time !== 'number' ||
        !Number.isFinite(payload.auth_time) ||
        payload.auth_time > nowSeconds + clockSkewSeconds)
    ) {
      throw new Error('INVALID_TOKEN_AUTH_TIME');
    }

    if (payload.aud !== projectId) {
      throw new Error('INVALID_TOKEN_AUD');
    }
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
      throw new Error('INVALID_TOKEN_ISS');
    }
    if (typeof payload.sub !== 'string' || payload.sub.trim().length === 0 || payload.sub.length > 128) {
      throw new Error('INVALID_TOKEN_SUB');
    }

    let jwks = await loadKeys(false);
    let publicKey = jwks.keysByKid.get(kid);
    if (!publicKey) {
      jwks = await loadKeys(true);
      publicKey = jwks.keysByKid.get(kid);
    }
    if (!publicKey) {
      throw new Error('UNKNOWN_JWT_KID');
    }

    const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, 'ascii');
    const signature = Buffer.from(encodedSignature, 'base64url');
    if (signature.length === 0) {
      throw new Error('INVALID_TOKEN_SIGNATURE');
    }

    const verified = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);
    if (!verified) {
      throw new Error('INVALID_TOKEN_SIGNATURE');
    }

    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      emailVerified: typeof payload.email_verified === 'boolean' ? payload.email_verified : undefined,
    };
  };
}

export function extractBearerToken(headerValue: unknown): string | null {
  if (typeof headerValue !== 'string') return null;
  const trimmed = headerValue.trim();
  const match = trimmed.match(/^Bearer\s+(\S+)$/i);
  if (!match) return null;
  const token = match[1];
  if (!token || token.length > MAX_TOKEN_LENGTH) return null;
  return token;
}

export function createFirebaseAuthMiddleware(
  verifyIdToken: (token: string) => Promise<VerifiedFirebaseUser>
) {
  return async function requireFirebaseAuth(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="api"');
      res.status(401).json({
        error: 'Autenticación requerida. Inicia sesión con Google para utilizar esta función.',
      });
      return;
    }

    try {
      const user = await verifyIdToken(token);
      req.auth = user;
      next();
    } catch {
      res.setHeader('WWW-Authenticate', 'Bearer realm="api", error="invalid_token"');
      res.status(401).json({
        error: 'Sesión no válida o expirada. Vuelve a iniciar sesión con Google.',
      });
    }
  };
}
