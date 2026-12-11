import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('a guest can open a plan and refresh its URL without storing a token', async ({ page }) => {
  // Пресет выдаёт гостевую сессию; X-TN-Browser просит сервер отдать её cookie,
  // id профиля приложение читает из localStorage.
  await page.goto('/');
  const preset = await page.request.post('/api/presets/spo_combo', { headers: { 'X-TN-Browser': '1' } });
  expect(preset.ok()).toBeTruthy();
  const { active_profile: active } = await preset.json();
  await page.evaluate((id) => localStorage.setItem('tn_profile', String(id)), active.id);
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Мой план' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('tn_token'))).toBeNull();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Мой план' })).toBeVisible();

  await page.route('**/api/profiles/*', (route) => route.fulfill({
    status: 401, json: { detail: 'Сессия истекла' },
  }));
  await page.reload();
  await expect(page).toHaveURL(/\/auth$/);
  await expect(page.getByRole('alert')).toHaveText('Сессия истекла. Войдите снова.');
});

test('the catalog hides previous results immediately when a new search starts', async ({ page }) => {
  await page.goto('/catalog');
  const results = page.locator('.directory-list');
  await expect(results.getByRole('listitem').first()).toBeVisible();

  let release = () => {};
  const wait = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/catalog/search?**', async (route) => {
    await wait;
    await route.fulfill({ json: { items: [], total: 0, page_size: 25, regions: [] } });
  });

  await page.getByRole('searchbox').fill('другая программа');
  await expect(page.getByRole('status')).toContainText('Ищем');
  await expect(results.getByRole('listitem')).toHaveCount(0);
  release();
  await expect(page.getByRole('status')).toHaveText('0 вузов');
});

test('the API client reports a timeout', async ({ page }) => {
  await page.goto('/auth');
  await page.route('**/api/slow', (route) => route.fulfill({ json: {} }));
  const message = await page.evaluate(async () => {
    const path = '/src/api.ts';
    const { request } = await import(path);
    window.fetch = (_input, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
    try { await request('/api/slow', { timeoutMs: 20 }); }
    catch (error) { return (error as Error).message; }
    return '';
  });
  expect(message).toBe('Сервис долго не отвечает. Попробуйте ещё раз.');
});

test('catalog navigation and keyboard landmarks pass the accessibility smoke check', async ({ page }) => {
  await page.goto('/catalog');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Перейти к содержимому' })).toBeFocused();
  await expect(page.getByRole('group', { name: 'Разделы каталога' }).getByRole('button', { pressed: true })).toHaveText('Вузы');
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(results.violations).toEqual([]);
});

test('a late refresh cannot overwrite the selected child', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  const preset = await page.request.post('/api/presets/parent_view', { headers: { 'X-TN-Browser': '1' } });
  expect(preset.ok()).toBeTruthy();
  const { active_profile: active } = await preset.json();
  await page.evaluate((id) => localStorage.setItem('tn_profile', String(id)), active.id);
  await page.goto('/parent');
  await expect(page.getByRole('button', { name: 'Александра' })).toHaveAttribute('aria-pressed', 'true');

  let release = () => {};
  let indicateRefresh = () => {};
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const refreshStarted = new Promise<void>((resolve) => { indicateRefresh = resolve; });
  let first = true;
  await page.route('**/api/profiles/*', async (route) => {
    if (first) {
      first = false;
      indicateRefresh();
      await wait;
    }
    await route.continue().catch(() => undefined);
  });

  await page.clock.fastForward(46_000);
  await refreshStarted;
  try {
    await page.getByRole('button', { name: 'Максим' }).click();
    await expect(page.getByRole('button', { name: 'Максим' })).toHaveAttribute('aria-pressed', 'true');
  } finally {
    release();
  }
  await expect(page.getByText('4.35')).toBeVisible();
});
