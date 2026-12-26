// Variables minimales pour l'API en test. DATABASE_URL doit pointer vers une
// base JETABLE : les tests y créent des familles et la vident à la fin.
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';
process.env.DIRECT_URL = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL requis pour les tests d\'intégration (base de test jetable).');
}

// Les limites de débit (10 connexions / 15 min) bloqueraient la suite de tests.
jest.mock('express-rate-limit', () => ({
  __esModule: true,
  default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
