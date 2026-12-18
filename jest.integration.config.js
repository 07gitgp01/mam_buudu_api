/** @type {import('jest').Config} */
// Tests d'intégration : vraie base PostgreSQL (DATABASE_URL), app Express via supertest.
// Lancer avec `npm run test:integration` (voir README, section Tests).
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: 'src',
  testMatch: ['**/__integration__/**/*.test.ts'],
  setupFiles: ['<rootDir>/__integration__/env.ts'],
  maxWorkers: 1,
  testTimeout: 30000,
};
