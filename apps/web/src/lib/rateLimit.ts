import crypto from 'node:crypto';

import { consumeRateLimit } from './convex';

/** Convex rejects anything else, so the derivation below must always match. */
export const RATE_LIMIT_KEY_PATTERN = /^(ip|ua):[a-f0-9]{64}$/;

const DEV_SALT = 'synac-dev-rate-limit-salt';

let salt: string | null = null;

function getSalt(): string {
  if (salt) return salt;
  const configured = process.env.SYNAC_RATE_LIMIT_SALT?.trim();
  if (configured) {
    salt = configured;
    return salt;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SYNAC_RATE_LIMIT_SALT is not configured');
  }
  salt = DEV_SALT;
  return salt;
}

function trustedProxyHops(): number {
  const configured = Math.floor(
    Number(process.env.SYNAC_TRUSTED_PROXY_HOPS ?? 1),
  );
  return Number.isFinite(configured) && configured >= 1 ? configured : 1;
}

/**
 * The client address is the entry `SYNAC_TRUSTED_PROXY_HOPS` from the right of
 * x-forwarded-for: everything to its right was appended by infrastructure we
 * operate, everything to its left is caller-supplied and forgeable. Buckets are
 * keyed by a salted hash so no raw address reaches the database.
 */
export function deriveRateLimitKey(headers: Headers): string {
  const forwarded = (headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const address = forwarded[forwarded.length - trustedProxyHops()];
  if (address) return `ip:${hash(address)}`;
  return `ua:${hash(headers.get('user-agent') ?? '')}`;
}

function hash(value: string): string {
  return crypto
    .createHash('sha256')
    .update(`${getSalt()}:${value}`)
    .digest('hex');
}

type RateLimitVerdict = { allowed: boolean; retryAfterSeconds: number };

/** Limits per scope are configured in convex/rateLimit.ts. */
export async function enforceRateLimit(
  headers: Headers,
): Promise<RateLimitVerdict> {
  return consumeRateLimit(deriveRateLimitKey(headers));
}

/** The same budget as the limiter's, see convex/rateLimit.ts. */
const LOCAL_LIMIT = 60;
const LOCAL_WINDOW_MS = 60_000;

let localWindow = { endsAt: 0, used: new Map<string, number>() };

/**
 * Counts in this server's memory. It is looser than the real limiter, because
 * every server instance counts for itself, but it needs no backend.
 */
function consumeLocally(key: string): RateLimitVerdict {
  const now = Date.now();
  if (now >= localWindow.endsAt) {
    const counts = new Map<string, number>();
    localWindow = { endsAt: now + LOCAL_WINDOW_MS, used: counts };
    // Without this the counts would stay in memory until the next outage.
    setTimeout(() => counts.clear(), LOCAL_WINDOW_MS).unref();
  }
  const used = (localWindow.used.get(key) ?? 0) + 1;
  localWindow.used.set(key, used);
  return used <= LOCAL_LIMIT
    ? { allowed: true, retryAfterSeconds: 0 }
    : {
        allowed: false,
        retryAfterSeconds: Math.ceil((localWindow.endsAt - now) / 1000),
      };
}

/**
 * Page variant: a limiter that is unreachable must not turn a reader's search
 * into a 500. The count in memory takes over instead, so a flood that slows the
 * limiter down does not lift the limit.
 */
export async function enforcePageRateLimit(
  headers: Headers,
): Promise<RateLimitVerdict> {
  let key: string | null = null;
  try {
    key = deriveRateLimitKey(headers);
    return await consumeRateLimit(key);
  } catch {
    return key ? consumeLocally(key) : { allowed: true, retryAfterSeconds: 0 };
  }
}
