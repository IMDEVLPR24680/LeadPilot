import type { Config } from 'jest';

/**
 * End-to-end tests against a real Postgres + Redis (CI service containers or
 * `pnpm db:up`). The database must be migrated and seeded first.
 */
const config: Config = {
  rootDir: '.',
  testEnvironment: 'node',
  testRegex: '.e2e-spec.ts$',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/../tsconfig.json' }] },
  moduleFileExtensions: ['ts', 'js', 'json'],
  setupFiles: ['<rootDir>/setup-env.ts'],
  testTimeout: 30_000,
};

export default config;
