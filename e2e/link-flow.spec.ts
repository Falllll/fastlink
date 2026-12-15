// The core flow, end to end, through the real dashboard and api:
// register -> create link -> open the short link (302) -> stats page shows the click ->
// create an API key -> GET /api/links with it -> revoke -> the same call gets 401.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { API_URL } from './playwright.config.ts';

const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

async function expectNoA11yViolations(page: Page, screen: string): Promise<void> {
  const result = await new AxeBuilder({ page }).analyze();
  const summary = result.violations.flatMap((v) =>
    v.nodes.map((n) => `${v.id} (${v.impact}) at ${n.target.join(' ')}: ${n.failureSummary?.replace(/\s+/g, ' ') ?? v.help}`),
  );
  expect(summary, `axe violations on ${screen}`).toEqual([]);
}

test.beforeEach(async ({ page }) => {
  page.on('console', (msg) => {
    if (msg.type() === 'error') throw new Error(`console error: ${msg.text()}`);
  });
  page.on('response', (res) => {
    if (res.status() >= 500) throw new Error(`${res.status()} on ${res.url()}`);
  });
});

test('register, shorten, redirect, see the click, then use and revoke an API key', async ({ page, request }) => {
  const email = `e2e-${Date.now()}@example.com`;

  // 1. Register (lands on the dashboard with a session).
  await page.goto('/register');
  await expect(page.getByRole('heading', { name: 'Create an account' })).toBeVisible();
  await expectNoA11yViolations(page, 'register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Shorten a link' })).toBeVisible();

  // 2. Create a link.
  const target = `https://example.com/e2e/${Date.now()}`;
  await page.getByLabel('Long URL').fill(target);
  await page.getByRole('button', { name: 'Shorten' }).click();
  const statsLink = page.getByRole('link', { name: /^0 clicks ?, stats for \S+$/ });
  await expect(statsLink).toBeVisible();
  await expectNoA11yViolations(page, 'links');
  const code = /stats for ([A-Za-z0-9_-]+)/.exec((await statsLink.textContent()) ?? '')?.[1];
  expect(code).toBeTruthy();

  // 3. Open the short link as a desktop browser would: 302 to the target, no redirect followed.
  const redirect = await request.get(`${API_URL}/${code}`, {
    maxRedirects: 0,
    headers: { 'user-agent': DESKTOP_CHROME_UA, referer: 'https://news.example.org/post/1' },
  });
  expect(redirect.status()).toBe(302);
  expect(redirect.headers()['location']).toBe(target);

  // 4. The stats page shows the click once the batcher has flushed (about 1 s).
  await statsLink.click();
  await expect(page.getByRole('heading', { level: 1, name: code })).toBeVisible();
  const clicks = page.getByRole('region', { name: /Clicks · last 7 days/ });
  await expect(async () => {
    await page.reload();
    await expect(clicks.getByText('1', { exact: true })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(page.getByText('1 clicks all time, bots included')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Top referrers' }).getByText('news.example.org')).toBeVisible();
  await expectNoA11yViolations(page, 'stats');

  // 5. Create an API key; the full key is shown once.
  await page.getByRole('link', { name: 'API keys' }).click();
  await expect(page.getByRole('heading', { name: 'API keys' })).toBeVisible();
  await page.getByLabel('Key name').fill('e2e script');
  await page.getByRole('button', { name: 'Create key' }).click();
  const keyField = page.getByRole('textbox', { name: 'New API key' });
  await expect(keyField).toHaveValue(/^fl_/);
  const apiKey = await keyField.inputValue();
  await expectNoA11yViolations(page, 'keys');

  // 6. The REST API accepts the key (no cookie: Playwright's request context is separate).
  const auth = { authorization: `Bearer ${apiKey}` };
  const listed = await request.get(`${API_URL}/api/links`, { headers: auth });
  expect(listed.status()).toBe(200);
  const body = (await listed.json()) as { data: { links: { code: string }[] } };
  expect(body.data.links.map((l) => l.code)).toContain(code);

  // 7. Revoke in the dashboard (with its confirm step); the same call now fails.
  await page.getByRole('button', { name: 'I’ve saved it' }).click();
  await page.getByRole('button', { name: 'Revoke e2e script' }).click();
  await page.getByRole('button', { name: 'Revoke', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Revoke e2e script' })).toBeHidden();

  const afterRevoke = await request.get(`${API_URL}/api/links`, { headers: auth });
  expect(afterRevoke.status()).toBe(401);
});
