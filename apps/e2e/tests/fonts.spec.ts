import { expect, test, type Page } from '@playwright/test';

/** A page with fixed text, so new content cannot change which fonts it needs. */
const PLAIN_PAGE = '/legal/privacy';

/** Records the font files a page fetches, by name without the build hash. */
function recordFonts(page: Page): string[] {
  const files: string[] = [];
  page.on('request', (request) => {
    const name = /\/media\/([a-z_]+)[^/]*\.woff2$/.exec(request.url())?.[1];
    if (name) files.push(name);
  });
  return files;
}

/** The fonts the browser drew an element's text with. */
async function drawnFonts(page: Page, selector: string): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector,
  });
  const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
  await cdp.detach();
  return fonts.map((font) => font.familyName);
}

test('a phone loads one font file for a page without code', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const files = recordFonts(page);
  await page.goto(PLAIN_PAGE, { waitUntil: 'networkidle' });
  expect(files).toEqual(['geist_latin']);
});

test('the ⌘K hint does not load the second Mono file', async ({ page }) => {
  const files = recordFonts(page);
  await page.goto(PLAIN_PAGE, { waitUntil: 'networkidle' });
  expect(files.sort()).toEqual(['geist_latin', 'geist_mono_latin']);
});

test('a character outside the Latin file still renders in Geist', async ({
  page,
}) => {
  const files = recordFonts(page);
  await page.goto('/about', { waitUntil: 'networkidle' });
  expect(files).not.toContain('geist_rest');

  await page.locator('h1').evaluate((heading) => {
    heading.textContent = 'Безопасность';
  });
  await expect.poll(() => files).toContain('geist_rest');
  await expect.poll(() => drawnFonts(page, 'h1')).toEqual(['Geist']);
});
