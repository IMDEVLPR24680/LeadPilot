import { composeDatabaseUrl } from './env';

describe('composeDatabaseUrl', () => {
  it('builds a TLS connection string from the RDS secret parts, encoding the password', () => {
    const e: NodeJS.ProcessEnv = { DB_HOST: 'db.internal', DB_USER: 'leadpilot', DB_PASSWORD: 'p@ss:w/rd#1', DB_NAME: 'leadpilot' };
    composeDatabaseUrl(e);
    expect(e.DATABASE_URL).toBe('postgresql://leadpilot:p%40ss%3Aw%2Frd%231@db.internal:5432/leadpilot?schema=public&sslmode=require');
  });

  it('leaves an explicit DATABASE_URL alone, and does nothing without the parts', () => {
    const set: NodeJS.ProcessEnv = { DATABASE_URL: 'postgresql://x', DB_HOST: 'h', DB_PASSWORD: 'p' };
    composeDatabaseUrl(set);
    expect(set.DATABASE_URL).toBe('postgresql://x');
    const none: NodeJS.ProcessEnv = {};
    composeDatabaseUrl(none);
    expect(none.DATABASE_URL).toBeUndefined();
  });
});
