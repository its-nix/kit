import { createHmac } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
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

// Deliver a customer state as a webhook signed with the given secret, and return the response status.
// The request must carry no session cookie: Better Auth answers that with its own 403, before the signature check.
const deliver = async (request: APIRequestContext, secret: string, timestamp: Date, data: object) => {
	const body = JSON.stringify({ type: 'customer.state_changed', timestamp, data });
	const [id, sentAt] = ['test-delivery', `${Math.floor(Date.now() / 1000)}`];
	const signature = createHmac('sha256', secret).update(`${id}.${sentAt}.${body}`).digest('base64');
	const response = await request.post('/api/auth/polar/webhooks', {
		headers: {
			'content-type': 'application/json',
			'webhook-id': id,
			'webhook-timestamp': sentAt,
			'webhook-signature': `v1,${signature}`
		},
		data: body
	});
	return response.status();
};

test('a customer subscribes in Polar, gets the plan, and loses it when the subscription ends', async ({ page, request }) => {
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

	const freeAt = new Date();
	const freeState = await polar.customers.getStateExternal(user.id);
	expect(await deliver(request, 'not the webhook secret', freeAt, freeState)).toBe(403);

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
	const confirmed = page.waitForResponse(/\/v1\/checkouts\/client\/[^/]+\/confirm$/, { timeout: 60_000 });
	await page.getByRole('button', { name: 'Subscribe now' }).press('Enter');
	const confirmation = await confirmed;
	// Repeated runs meet Polar's rate limit here. Wait it out; do not retry in a loop.
	expect(confirmation.status(), `Polar refused the payment, retry-after: ${confirmation.headers()['retry-after']}`).toBe(200);
	await page.waitForURL(/\/demo\/better-auth\?checkout_id=/, { timeout: 90_000 });

	// Only Polar's webhook can open the route; the redirect back grants nothing.
	await expect.poll(pro, { timeout: 60_000 }).toBe(200);
	// The state from before the purchase, delivered late with a valid signature, must not take the plan away.
	expect(await deliver(request, process.env.POLAR_WEBHOOK_SECRET!, freeAt, freeState)).toBe(200);
	expect(await pro()).toBe(200);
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
