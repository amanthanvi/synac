export type RateLimitVerdict = { allowed: boolean; retryAfterSeconds: number };

/** One limiter call. It must stop its request when the signal aborts. */
type LimiterCall = (signal: AbortSignal) => Promise<RateLimitVerdict>;

type Waiter = {
  call: LimiterCall;
  joinedAt: number;
  resolve: (verdict: RateLimitVerdict) => void;
  reject: (error: unknown) => void;
};

type Refusal = {
  /** The window cannot reset before this, so no call is needed until then. */
  certainUntil: number;
  /** The window has reset by this time. */
  retryAt: number;
};

/**
 * How long one limiter call may take, conflict retries included. A healthy call
 * adds about 40 ms in production, but a busy Convex deployment may hold a
 * mutation for 5 seconds before it runs, and then gives its code 1 second. A
 * shorter timeout turns a busy limiter into errors; a call that is silent for
 * longer than this is hung.
 */
export const CALL_TIMEOUT_MS = 6_000;

/**
 * How long a request may wait behind other requests from the same caller. A
 * caller who spends a whole 60-request budget at once needs a little over 2
 * seconds in production, so this leaves room for a limiter four times slower.
 */
export const MAX_WAIT_MS = 10_000;

/** Well over a full budget, so only a flood meets it. */
export const MAX_WAITING = 200;

/**
 * Calls one server instance has open at once, over all callers. Convex runs 16
 * mutations at a time on its smaller plans and fails one that waits 5 seconds
 * for its turn, so a crowd has to line up here instead. A caller holds at most
 * one of these places, so a flood from one address cannot fill them.
 */
export const MAX_IN_FLIGHT = 64;

/** Attempts per call when another server instance writes the same bucket. */
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 25;

/**
 * Answer when a caller has too many requests of its own in line. It is a
 * refusal, not an error: on an error the search page falls back to a looser
 * count in memory, so an error here would let more of a flood through.
 */
const LINE_TOO_LONG: RateLimitVerdict = {
  allowed: false,
  retryAfterSeconds: 1,
};

/**
 * Convex answers this when a transaction lost to another write on every one of
 * its own retries. Nothing was committed, so asking again cannot charge the
 * caller twice. No other failure gives that guarantee, so nothing else retries.
 */
function isWriteConflict(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes('OptimisticConcurrencyControlFailure')
  );
}

class LimiterTimeout extends Error {
  constructor() {
    super(`Rate limiter did not answer within ${CALL_TIMEOUT_MS} ms`);
    this.name = 'LimiterTimeout';
  }
}

async function callWithRetry(
  call: LimiterCall,
  signal: AbortSignal,
): Promise<RateLimitVerdict> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call(signal);
    } catch (error) {
      if (attempt === MAX_ATTEMPTS || !isWriteConflict(error)) throw error;
    }
    const delay = RETRY_DELAY_MS * attempt * (1 + Math.random());
    await new Promise((resolve) => setTimeout(resolve, delay));
    signal.throwIfAborted();
  }
}

function callWithTimeout(call: LimiterCall): Promise<RateLimitVerdict> {
  const controller = new AbortController();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new LimiterTimeout());
      controller.abort();
    }, CALL_TIMEOUT_MS);
    callWithRetry(call, controller.signal)
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });
}

/** Hands out a fixed number of places, first come, first served. */
function createPlaces(count: number) {
  const waiting: Array<() => void> = [];
  let free = count;
  return {
    /** `null` when a place was free, or else a promise for the next one. */
    take(): Promise<void> | null {
      if (free === 0) return new Promise((resolve) => waiting.push(resolve));
      free--;
      return null;
    },
    giveBack(): void {
      const next = waiting.shift();
      if (next) next();
      else free++;
    },
  };
}

/**
 * Sends limiter calls one at a time per key and in parallel across keys. Calls
 * for one key write the same row, so sending them together makes some of them
 * fail; calls for different keys have no reason to wait for each other.
 *
 * Keys come from caller addresses, so nothing is kept for an idle key: a line
 * exists only while its calls run, and a refusal only until its window resets.
 */
export function createRateLimitQueue() {
  const lines = new Map<string, Waiter[]>();
  const refusals = new Map<string, Refusal>();
  const places = createPlaces(MAX_IN_FLIGHT);

  function remember(key: string, startedAt: number, seconds: number): void {
    const now = Date.now();
    // The limiter rounds up to whole seconds. Counting from before the call and
    // dropping one second keeps this inside the real window.
    const certainUntil = startedAt + (seconds - 1) * 1000;
    if (certainUntil <= now) return;
    const refusal = { certainUntil, retryAt: now + seconds * 1000 };
    refusals.set(key, refusal);
    setTimeout(() => {
      if (refusals.get(key) === refusal) refusals.delete(key);
    }, certainUntil - now).unref();
  }

  async function serve(key: string, line: Waiter[]): Promise<void> {
    let failure: { error: unknown } | null = null;
    for (let next = line.shift(); next; next = line.shift()) {
      const calledAt = Date.now();
      if (calledAt - next.joinedAt > MAX_WAIT_MS) {
        // Behind a failing limiter this is the limiter's fault, not the caller's.
        if (failure) next.reject(failure.error);
        else next.resolve(LINE_TOO_LONG);
        continue;
      }
      const place = places.take();
      if (place) await place;
      const startedAt = Date.now();
      try {
        // Too many other callers are waiting, which is not this caller's fault.
        if (startedAt - calledAt > MAX_WAIT_MS) throw new LimiterTimeout();
        const verdict = await callWithTimeout(next.call);
        failure = null;
        next.resolve(verdict);
        if (!verdict.allowed) {
          remember(key, startedAt, verdict.retryAfterSeconds);
          for (const waiter of line.splice(0)) waiter.resolve(verdict);
        }
      } catch (error) {
        failure = { error };
        next.reject(error);
        if (error instanceof LimiterTimeout) {
          // Asking again for each of them could take a full timeout every time.
          for (const waiter of line.splice(0)) waiter.reject(error);
        }
      } finally {
        places.giveBack();
      }
    }
    lines.delete(key);
  }

  return {
    consume(key: string, call: LimiterCall): Promise<RateLimitVerdict> {
      const now = Date.now();
      const refusal = refusals.get(key);
      if (refusal && now < refusal.certainUntil) {
        const seconds = Math.ceil((refusal.retryAt - now) / 1000);
        return Promise.resolve({ allowed: false, retryAfterSeconds: seconds });
      }
      return new Promise((resolve, reject) => {
        const waiter: Waiter = { call, joinedAt: now, resolve, reject };
        const line = lines.get(key);
        if (!line) {
          const started = [waiter];
          lines.set(key, started);
          void serve(key, started);
        } else if (line.length >= MAX_WAITING) {
          resolve(LINE_TOO_LONG);
        } else {
          line.push(waiter);
        }
      });
    },
    /** Keys currently held in memory. */
    size: () => lines.size + refusals.size,
  };
}
