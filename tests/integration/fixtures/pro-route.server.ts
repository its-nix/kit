import { error, text } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { hasPlan } from '#lib/server/billing.ts';

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) error(401, 'Sign in first');
	if (!(await hasPlan(locals.user.id))) error(402, 'The Pro plan is required');
	return text('Pro content');
};
