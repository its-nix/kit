import { expect, test } from '@playwright/test';

test('a visitor registers, signs out and signs back in', async ({ page }) => {
	const email = `flow-${Date.now()}@example.test`;
	await page.goto('/demo/better-auth/login');
	await page.getByLabel('Email').fill(email);
	await page.getByLabel('Password').fill('correct horse battery staple');
	await page.getByLabel('Name (for registration)').fill('Flow Tester');
	await page.getByRole('button', { name: 'Register' }).click();
	await expect(page.getByRole('heading', { name: 'Hi, Flow Tester!' })).toBeVisible();

	await page.getByRole('button', { name: 'Sign out' }).click();
	await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible();

	await page.getByLabel('Email').fill(email);
	await page.getByLabel('Password').fill('correct horse battery staple');
	await page.getByRole('button', { name: 'Login' }).click();
	await expect(page.getByRole('heading', { name: 'Hi, Flow Tester!' })).toBeVisible();
});

test('a wrong password is refused', async ({ page }) => {
	await page.goto('/demo/better-auth/login');
	await page.getByLabel('Email').fill('nobody@example.test');
	await page.getByLabel('Password').fill('wrong-password-123');
	await page.getByRole('button', { name: 'Login' }).click();
	await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible();
	await expect(page.locator('p[style="color: red"]')).not.toBeEmpty();
});
