// Polar billing for Better Auth. Polar's customer state decides who has the plan.
import { checkout, polar, portal, webhooks } from '@polar-sh/better-auth';
import { createPolarCore } from '@polar-sh/sdk/2026-10';
import { and, eq, lt } from 'drizzle-orm';
import { db } from '#lib/server/db/index.ts';
import { plan } from '#lib/server/db/billing.schema.ts';

export const hasPlan = async (userId: string) =>
	(await db.select().from(plan).where(and(eq(plan.userId, userId), plan.active))).length === 1;

export const billing = () => {
	const productId = process.env.POLAR_PRODUCT_ID!;
	return polar({
		client: createPolarCore({ accessToken: process.env.POLAR_ACCESS_TOKEN!, environment: 'sandbox' }),
		createCustomerOnSignUp: true,
		use: [
			checkout({
				products: [{ productId, slug: 'pro' }],
				successUrl: '/demo/better-auth?checkout_id={CHECKOUT_ID}',
				authenticatedUsersOnly: true
			}),
			portal(),
			webhooks({
				secret: process.env.POLAR_WEBHOOK_SECRET!,
				onCustomerStateChanged: async ({ timestamp, data }) => {
					if (!data.external_id) return;
					const state = {
						active: data.active_subscriptions.some((subscription) => subscription.product_id === productId),
						changedAt: new Date(timestamp)
					};
					// Deliveries can arrive late or twice, so an older state never replaces a newer one.
					await db
						.insert(plan)
						.values({ userId: data.external_id, ...state })
						.onConflictDoUpdate({ target: plan.userId, set: state, setWhere: lt(plan.changedAt, state.changedAt) });
				}
			})
		]
	});
};
