import { expect, test } from '@playwright/test';

// The app's fonts come from the site itself, so they load under the production CSP
// (`vite preview` sends it) and with no remote requests.
test('app fonts load from the site under the production CSP', async ({ page }) => {
  const remote: string[] = [];
  const blocked: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith('http://localhost:')) remote.push(r.url());
  });
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) blocked.push(m.text());
  });

  await page.goto('/');
  const loaded = await page.evaluate(async () => {
    const faces = ['600 16px "Space Grotesk"', '400 16px "IBM Plex Sans"', '500 16px "IBM Plex Mono"'];
    await Promise.all(faces.map((f) => document.fonts.load(f)));
    return faces.map((f) => document.fonts.check(f));
  });

  expect(loaded).toEqual([true, true, true]);
  expect(remote).toEqual([]);
  expect(blocked).toEqual([]);
});
