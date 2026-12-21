/**
 * Shared Sentry settings for the console (P6). Errors only, and nothing about the person
 * or the lead: no request data, headers, cookies, query strings or user details, and
 * breadcrumb URLs lose their query strings (searches can hold names or emails).
 */
type Scrubbable = { request?: unknown; user?: unknown; extra?: unknown };
type Crumb = { data?: Record<string, unknown> | undefined };

export function scrubEvent<T extends Scrubbable>(event: T): T {
  delete event.request;
  delete event.user;
  delete event.extra;
  return event;
}

export function scrubBreadcrumb<T extends Crumb>(crumb: T): T {
  for (const key of ['url', 'from', 'to']) {
    const v = crumb.data?.[key];
    if (typeof v === 'string') crumb.data![key] = v.split('?')[0];
  }
  return crumb;
}

export const sentryOptions = {
  environment: process.env.NEXT_PUBLIC_DEPLOY_ENV ?? 'dev',
  tracesSampleRate: 0,
  dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
  beforeSend: scrubEvent,
  beforeBreadcrumb: scrubBreadcrumb,
};
