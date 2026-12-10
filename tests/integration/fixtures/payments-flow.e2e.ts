import { expect, test, type Page } from '@playwright/test';
import { createPolar } from '@polar-sh/sdk/2026-10';

const polar = createPolar({ accessToken: process.env.POLAR_ACCESS_TOKEN!, environment: 'sandbox' });

// Call the app's auth API from the page, so the request carries its session and origin.
const post = (page: Page, path: string, body: object) =>
	page.evaluate(
		async ([path, body]) => {
			const response = await fetch(`/api/auth${path}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body
			});
			return response.json();
		},
		[path, JSON.stringify(body)]
	);

test('a customer subscribes in Polar, gets the plan, and loses it when the subscription ends', async ({ page }) => {
	test.setTimeout(240_000);
	const pro = async () => (await page.request.get('/pro')).status();
	expect(await pro()).toBe(401);

	// Polar refuses domains that do not accept mail, such as example.com. The sandbox mails only organization members.
	const email = `polar-${Date.now()}@meabeclick.com`;
	await page.goto('/demo/better-auth/login');
	await page.getByLabel('Email').fill(email);
	await page.getByLabel('Password').fill('correct horse battery staple');
	await page.getByLabel('Name (for registration)').fill('Paying Tester');
	await page.getByRole('button', { name: 'Register' }).click();
	await expect(page.getByRole('heading', { name: 'Hi, Paying Tester!' })).toBeVisible();
	expect(await pro()).toBe(402);

	const { user } = await (await page.request.get('/api/auth/get-session')).json();
	const customer = await polar.customers.getExternal(user.id);
	expect(customer.email).toBe(email);

	const forged = await page.request.post('/api/auth/polar/webhooks', {
		headers: { 'webhook-id': 'forged', 'webhook-timestamp': `${Math.floor(Date.now() / 1000)}`, 'webhook-signature': 'v1,Zm9yZ2Vk' },
		data: { type: 'customer.state_changed', timestamp: new Date().toISOString(), data: { external_id: user.id } }
	});
	expect(forged.status()).toBe(403);

	const { url } = await post(page, '/checkout', { slug: 'pro', redirect: false });
	expect(new URL(url).host).toBe('sandbox.polar.sh');
	await page.goto(url);
	const card = page.frameLocator('iframe[src*="elements-inner-accessory-target"]');
	await card.getByLabel('Card number').fill('4242 4242 4242 4242');
	await card.getByLabel('Expiration date').fill('12 / 40');
	await card.getByLabel('Security code').fill('123');
	// The form re-renders while it loads, which can close the open list.
	await expect(async () => {
		await page.getByRole('combobox').filter({ hasText: 'Country' }).click({ timeout: 5_000 });
		await page.getByRole('option', { name: 'Israel' }).click({ timeout: 5_000 });
	}).toPass({ timeout: 60_000 });
	// By keyboard: the layout shifts when the card frame loses focus, so a mouse click can miss the button.
	await page.getByRole('button', { name: 'Subscribe now' }).press('Enter');
	await page.waitForURL(/\/demo\/better-auth\?checkout_id=/, { timeout: 90_000 });

	// Only Polar's webhook can open the route; the redirect back grants nothing.
	await expect.poll(pro, { timeout: 60_000 }).toBe(200);
	const orders = await polar.orders.list({ external_customer_id: user.id });
	expect(orders.items.map(({ paid, net_amount }) => ({ paid, net_amount }))).toEqual([{ paid: true, net_amount: 1900 }]);

	const portal = await post(page, '/customer/portal', { redirect: false });
	await page.goto(portal.url);
	await expect(page.getByText('NixKit validate').first()).toBeVisible({ timeout: 30_000 });

	const subscriptions = await polar.subscriptions.list({ external_customer_id: user.id, active: true });
	expect(subscriptions.items).toHaveLength(1);
	await polar.subscriptions.revoke(subscriptions.items[0].id);
	await expect.poll(pro, { timeout: 60_000 }).toBe(402);
});
