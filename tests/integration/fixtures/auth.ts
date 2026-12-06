import { ORIGIN, BETTER_AUTH_SECRET } from '$app/env/private';
import { betterAuth } from 'better-auth/minimal';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { sveltekitCookies } from 'better-auth/svelte-kit';
import { getRequestEvent } from '$app/server';
import { db } from '#lib/server/db/index.ts';
import nodemailer from 'nodemailer';

// Created on first send so the build does not need SMTP_URL.
const mail = () => nodemailer.createTransport(process.env.SMTP_URL);

export const auth = betterAuth({
	baseURL: ORIGIN,
	secret: BETTER_AUTH_SECRET,
	database: drizzleAdapter(db, { provider: 'pg' }),
	emailAndPassword: { enabled: true },
	emailVerification: {
		sendOnSignUp: true,
		sendVerificationEmail: async ({ user, url }) => {
			await mail().sendMail({
				from: 'App <no-reply@mail.example.test>',
				to: user.email,
				subject: 'Verify your email',
				text: `Open ${url} to verify your email.`,
				html: `<p><a href="${url}">Verify your email</a></p>`
			});
		}
	},
	plugins: [
		sveltekitCookies(getRequestEvent) // make sure this is the last plugin in the array
	]
});
