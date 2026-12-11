import { boolean, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

// No foreign key: Polar also reports customers whose user is gone, and those deliveries must still succeed.
export const plan = pgTable('plan', {
	userId: text('user_id').primaryKey(),
	active: boolean('active').notNull(),
	changedAt: timestamp('changed_at', { withTimezone: true }).notNull()
});
