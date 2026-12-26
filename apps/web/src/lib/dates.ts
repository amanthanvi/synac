/**
 * Shared, because building a formatter costs about 50 times more than using one
 * and list pages format a date per row. With no `timeZone` set, days are in the
 * server's zone (UTC on Vercel), read once when this module loads.
 */
const DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: '2-digit',
});

/** The one date format used across the site. */
export function formatDate(value: Date): string {
  return DATE_FORMAT.format(value);
}
