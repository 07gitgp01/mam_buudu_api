import express from 'express';
import { AddressInfo } from 'net';
import { Server } from 'http';

// Base simulée : on vérifie la réponse HTTP réelle des routes, sans PostgreSQL.
const ligne = {
  id: 'f1', nom: 'Sawadogo', codeUnique: 'SAWA-1', statut: 'actif',
  viewonlyUsername: 'famille-sawadogo', viewonlyPassword: 'abc12345', viewonlyPasswordHash: '$2a$10$empreinte',
};
jest.mock('../lib/prisma', () => ({
  prisma: {
    famille: {
      findUnique: jest.fn(async () => ({ ...ligne, membres: [] })),
      findMany: jest.fn(async () => [{ ...ligne }]),
      update: jest.fn(async () => ({ ...ligne })),
      count: jest.fn(async () => 1),
    },
    auditLog: { create: jest.fn(async () => ({})) },
  },
}));
jest.mock('../lib/notifications', () => ({ notifyUser: jest.fn(), notifyFamille: jest.fn() }));
jest.mock('../middleware/auth', () => ({
  ...jest.requireActual('../middleware/auth'),
  requireAuth: (req: any, _res: any, next: () => void) => { req.user = { id: 'u1', familleId: 'f1', role: 'membre' }; next(); },
}));
jest.mock('../middleware/superadmin', () => ({
  ...jest.requireActual('../middleware/superadmin'),
  requireSuperAdmin: (req: any, _res: any, next: () => void) => { req.superadmin = { id: 'sa', platformRole: 'superadmin' }; next(); },
}));

import famillesRouter from '../routes/familles';
import superadminRouter from '../routes/superadmin';

let server: Server;
let base: string;
beforeAll(done => {
  const app = express();
  app.use(express.json());
  app.use('/api/familles', famillesRouter);
  app.use('/api/superadmin', superadminRouter);
  server = app.listen(0, () => {
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    done();
  });
});
afterAll(done => { server.close(done); });

describe('Le mot de passe lecture seule ne sort pas avec les infos de la famille', () => {
  it.each([
    ['GET', '/api/familles/current'],
    ['GET', '/api/superadmin/familles'],
    ['GET', '/api/superadmin/familles/f1'],
    ['PATCH', '/api/superadmin/familles/f1'],
  ])('%s %s', async (method, chemin) => {
    const res = await fetch(base + chemin, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(method === 'PATCH' ? { body: JSON.stringify({ statut: 'actif' }) } : {}),
    });
    const texte = await res.text();
    expect(res.status).toBe(200);
    expect(texte).toContain('Sawadogo');
    expect(texte).not.toMatch(/viewonlyPassword|abc12345|empreinte/);
  });
});
