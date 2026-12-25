/**
 * Preloaded into the `next start` that errorRetry.spec.ts runs. The server only
 * fetches from the Convex backend, so rejecting fetch looks like an outage to
 * this one server and leaves the shared backend alone.
 */
const realFetch = globalThis.fetch;
let down = false;

globalThis.fetch = (input, init) =>
  down ? Promise.reject(new TypeError('fetch failed')) : realFetch(input, init);

process.on('message', (state) => {
  down = state === 'down';
  process.send?.(state);
});

export {};
