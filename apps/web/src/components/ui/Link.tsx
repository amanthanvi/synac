import NextLink from 'next/link';
import type { ComponentProps } from 'react';

export type LinkProps = ComponentProps<typeof NextLink>;

/**
 * Internal link with prefetching off. Every route renders per request because
 * of the CSP nonce, and no route has a loading boundary, so a viewport
 * prefetch cannot carry page content. It only adds requests: one view of
 * /terms used to send more than 100.
 */
export function Link(props: LinkProps) {
  return <NextLink prefetch={false} {...props} />;
}
