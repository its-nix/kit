import * as Sentry from '@sentry/sveltekit';

// Any Sentry-compatible DSN works: GlitchTip or Sentry. No DSN, no reporting.
Sentry.init({ dsn: process.env.SENTRY_DSN, environment: process.env.SENTRY_ENVIRONMENT ?? 'production' });
