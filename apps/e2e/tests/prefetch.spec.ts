import { expect, test } from '@playwright/test';

import { ROUTES } from './helpers';

/** /terms carries the most links: nav, letters, entry rows, and footer. */
for (const path of [ROUTES.term, '/terms']) {
  test(`${path} sends no prefetch requests`, async ({ page }) => {
    const prefetches: string[] = [];
    page.on('request', (request) => {
      if ('next-router-prefetch' in request.headers()) {
        prefetches.push(request.url());
      }
    });

    await page.goto(path, { waitUntil: 'networkidle' });
    const footerLink = page
      .getByRole('contentinfo')
      .getByRole('link', { name: 'About' });
    await footerLink.scrollIntoViewIfNeeded();
    await footerLink.hover();
    await page.waitForLoadState('networkidle');
    // Prefetches start on a timer after a link becomes visible.
    await page.waitForTimeout(1_000);
    expect(prefetches).toEqual([]);

    await footerLink.click();
    await expect(page).toHaveURL(/\/about$/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'About SynAc' }),
    ).toBeVisible();
  });
}
