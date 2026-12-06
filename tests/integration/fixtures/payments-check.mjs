import assert from 'node:assert/strict';
import Stripe from 'stripe';

const stripe = new Stripe('sk_test_123', { host: 'localhost', port: Number(process.env.STRIPE_MOCK_PORT), protocol: 'http' });
const product = await stripe.products.create({ name: 'Pro' });
const price = await stripe.prices.create({ product: product.id, currency: 'usd', unit_amount: 1900, recurring: { interval: 'month' } });
const session = await stripe.checkout.sessions.create({
  mode: 'subscription',
  line_items: [{ price: price.id, quantity: 1 }],
  success_url: 'http://localhost/billing?ok=1',
  cancel_url: 'http://localhost/billing',
});
assert.equal(session.object, 'checkout.session');
const portal = await stripe.billingPortal.sessions.create({ customer: 'cus_123', return_url: 'http://localhost/billing' });
assert.equal(portal.object, 'billing_portal.session');

const secret = 'whsec_local_test';
const payload = JSON.stringify({ id: 'evt_1', object: 'event', type: 'checkout.session.completed', data: { object: { id: session.id, subscription: 'sub_1' } } });
const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
assert.equal(stripe.webhooks.constructEvent(payload, header, secret).type, 'checkout.session.completed');
assert.throws(() => stripe.webhooks.constructEvent(payload.replace('sub_1', 'sub_2'), header, secret),
  { type: 'StripeSignatureVerificationError' });
console.log('checkout, portal and signed webhook verified; tampered webhook rejected');
