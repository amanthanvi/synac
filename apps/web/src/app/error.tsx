'use client';

import type { ErrorInfo } from 'next/error';
import { useEffect, useRef, useState, useTransition } from 'react';

import { PageHeader } from '@/components/PageHeader';
import { Button, ButtonLink } from '@/components/ui/Button';

import layoutStyles from './_styles/Layout.module.css';

const RETRY_BUTTON_ID = 'error-retry';

export default function ErrorPage({ error, retry }: ErrorInfo) {
  const [isRetrying, startRetry] = useTransition();
  const [isOffline, setIsOffline] = useState(false);
  const hasRetried = useRef(false);
  const digest =
    error instanceof Error &&
    'digest' in error &&
    typeof error.digest === 'string'
      ? error.digest
      : null;

  // A failed retry remounts this page, which drops focus. This cleanup runs
  // once the new page is in the document, so Try again can take focus back.
  useEffect(
    () => () => {
      if (hasRetried.current && document.activeElement === document.body) {
        document.getElementById(RETRY_BUTTON_ID)?.focus();
      }
    },
    [],
  );

  function tryAgain() {
    if (isRetrying) return;
    // Offline, retry() falls back to a full page load, and the browser's own
    // error page would replace this one.
    const offline = !navigator.onLine;
    setIsOffline(offline);
    // reset() would re-render the failed response without fetching the page.
    if (offline) return;
    hasRetried.current = true;
    startRetry(retry);
  }

  return (
    <div className={layoutStyles.pageNarrow}>
      <PageHeader
        title="Something went wrong"
        subtitle="The page failed to load. Try again, or return home."
      />

      <div className={layoutStyles.stack}>
        <p className={`${layoutStyles.muted} ${layoutStyles.small}`}>
          {digest ? (
            <>
              Error ID: <span className={layoutStyles.mono}>{digest}</span>
            </>
          ) : (
            <>Error ID unavailable.</>
          )}
        </p>

        <div className={layoutStyles.row}>
          {/* aria-disabled, because disabled would drop keyboard focus. */}
          <Button
            id={RETRY_BUTTON_ID}
            type="button"
            variant="primary"
            aria-disabled={isRetrying}
            onClick={tryAgain}
          >
            Try again
          </Button>
          <ButtonLink href="/" size="sm">
            Home
          </ButtonLink>
          <ButtonLink href="/search" size="sm">
            Search
          </ButtonLink>
          <span
            role="status"
            className={`${layoutStyles.muted} ${layoutStyles.small}`}
          >
            {isRetrying
              ? 'Loading the page…'
              : isOffline
                ? 'You are offline. Reconnect, then try again.'
                : ''}
          </span>
        </div>
      </div>
    </div>
  );
}
