import { test, expect } from '@playwright/test';

test('shows the plan', async ({ page }) => {
  await page.goto('/account.html');
  await expect(page.locator('#plan')).toHaveText('Team');
});

test('shows the API key', async ({ page }) => {
  await page.goto('/account.html');
  await expect(page.locator('#api-key')).toHaveText(/^pk_demo_/);
});

test('loads the account page with a HAR recording', async ({ browser }, testInfo) => {
  const context = await browser.newContext({
    storageState: 'playwright/.auth/user.json',
    recordHar: { path: testInfo.outputPath('account.har') },
  });
  const page = await context.newPage();
  await page.goto('/account.html');
  await expect(page.locator('#name')).toHaveText('Demo User');
  await context.close();
});
