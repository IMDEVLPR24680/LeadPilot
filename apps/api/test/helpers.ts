import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { API_PREFIX, COOKIES, CSRF_HEADER } from '@leadpilot/shared';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/setup';
import { totp } from '../src/auth/totp';

export async function createTestApp(override: (b: TestingModuleBuilder) => TestingModuleBuilder = (b) => b): Promise<NestExpressApplication> {
  const moduleRef = await override(Test.createTestingModule({ imports: [AppModule] })).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: ['error'], rawBody: true });
  configureApp(app);
  await app.init();
  return app;
}

export const api = (path: string) => `${API_PREFIX}${path}`;

/** A cookie-jar client that behaves like the web console (cookies + CSRF header). */
export class Browser {
  private cookies = new Map<string, string>();
  constructor(private readonly app: NestExpressApplication) {}

  private absorb(res: request.Response) {
    const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
    for (const c of raw ?? []) {
      const [pair] = c.split(';');
      const idx = pair!.indexOf('=');
      const name = pair!.slice(0, idx);
      const value = pair!.slice(idx + 1);
      if (!value || /expires=Thu, 01 Jan 1970/i.test(c)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  cookie(name: string) {
    return this.cookies.get(name);
  }

  private header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async get(path: string): Promise<request.Response> {
    return this.absorb(await request(this.app.getHttpServer()).get(api(path)).set('Cookie', this.header()));
  }

  async send(
    method: 'post' | 'put' | 'patch' | 'delete',
    path: string,
    body?: object,
    opts: { csrf?: boolean } = {},
  ): Promise<request.Response> {
    let req = request(this.app.getHttpServer())[method](api(path)).set('Cookie', this.header());
    const csrf = this.cookies.get(COOKIES.csrf);
    if (opts.csrf !== false && csrf) req = req.set(CSRF_HEADER, csrf);
    return this.absorb(await (body ? req.send(body) : req));
  }
}

export interface Login {
  browser: Browser;
  totpSecret?: string;
}

/** Full sign-in, including forced 2FA enrolment when the role requires it. */
export async function signIn(app: NestExpressApplication, email: string, password: string, totpSecret?: string): Promise<Login> {
  const browser = new Browser(app);
  const res = await browser.send('post', '/auth/login', { email, password });
  if (res.status !== 200) throw new Error(`login ${res.status}: ${JSON.stringify(res.body)}`);

  if (res.body.status === 'ok') return { browser };

  if (res.body.status === 'mfa_required') {
    if (!totpSecret) throw new Error('2FA required but no secret');
    // Wait for a fresh step so the replay guard doesn't reject a reused code.
    await nextTotpStep();
    const v = await browser.send('post', '/auth/2fa/verify', { challengeToken: res.body.challengeToken, code: totp(totpSecret) });
    if (v.status !== 200) throw new Error(`2fa ${v.status}: ${JSON.stringify(v.body)}`);
    return { browser, totpSecret };
  }

  const setup = await browser.send('post', '/auth/2fa/forced-setup', { challengeToken: res.body.challengeToken });
  const secret: string = setup.body.secret;
  const enable = await browser.send('post', '/auth/2fa/forced-enable', {
    challengeToken: res.body.challengeToken,
    code: totp(secret),
  });
  if (enable.status !== 200) throw new Error(`forced-enable ${enable.status}: ${JSON.stringify(enable.body)}`);
  return { browser, totpSecret: secret };
}

/** Sleeps until the next 30-second TOTP window starts. */
export async function nextTotpStep(): Promise<void> {
  const msIntoStep = Date.now() % 30_000;
  await new Promise((r) => setTimeout(r, 30_000 - msIntoStep + 200));
}
