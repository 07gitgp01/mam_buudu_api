import express from 'express';
import { AddressInfo } from 'net';
import { Server } from 'http';

// ── Mock Prisma ──────────────────────────────────
const mockPrisma = {
  user: { findUnique: jest.fn() },
  famille: { findUnique: jest.fn() },
  familleMembre: { findUnique: jest.fn() },
  personne: { findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
  union: { findUnique: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
  unionParticipant: { deleteMany: jest.fn(), createMany: jest.fn() },
  filiation: { deleteMany: jest.fn(), createMany: jest.fn() },
  syncLog: { create: jest.fn() },
  $transaction: jest.fn(),
};
jest.mock('../lib/prisma', () => ({ prisma: mockPrisma }));

process.env.JWT_SECRET = 'test-secret';

import syncRouter from '../routes/sync';
import { generateToken, generateViewonlyToken } from '../middleware/auth';

const FAMILLE = 'f1';
const AUTRE_FAMILLE = 'f2';
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const U1 = '33333333-3333-4333-8333-333333333333';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/sync', syncRouter);
  await new Promise<void>(resolve => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
});

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1' });
  mockPrisma.famille.findUnique.mockResolvedValue({ id: FAMILLE });
  mockPrisma.familleMembre.findUnique.mockResolvedValue({ role: 'gestionnaire' });
  mockPrisma.personne.findMany.mockResolvedValue([]);
  mockPrisma.union.findUnique.mockResolvedValue(null);
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma));
});

function asRole(role: string) {
  mockPrisma.familleMembre.findUnique.mockResolvedValue({ role });
  return generateToken('u1', 'a@a.com', FAMILLE);
}

async function push(token: string, items: unknown[]) {
  const res = await fetch(`${baseUrl}/api/sync/push`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ items }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const personneItem = {
  entityType: 'personne',
  entityId: P1,
  operation: 'update',
  payload: { prenoms: 'Awa' },
};

function expectNoWrite() {
  expect(mockPrisma.personne.upsert).not.toHaveBeenCalled();
  expect(mockPrisma.personne.deleteMany).not.toHaveBeenCalled();
  expect(mockPrisma.union.upsert).not.toHaveBeenCalled();
  expect(mockPrisma.union.deleteMany).not.toHaveBeenCalled();
  expect(mockPrisma.filiation.deleteMany).not.toHaveBeenCalled();
  expect(mockPrisma.syncLog.create).not.toHaveBeenCalled();
}

describe('POST /api/sync/push : contrôle des rôles', () => {
  it('refuse un lien de partage lecture seule (403)', async () => {
    const { status } = await push(generateViewonlyToken(FAMILLE), [personneItem]);
    expect(status).toBe(403);
    expectNoWrite();
  });

  it("refuse un membre simple (rôle 'membre') (403)", async () => {
    const { status } = await push(asRole('membre'), [
      personneItem,
      { entityType: 'personne', entityId: P2, operation: 'delete' },
    ]);
    expect(status).toBe(403);
    expectNoWrite();
  });

  it('refuse une requête sans token (401)', async () => {
    const res = await fetch(`${baseUrl}/api/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [personneItem] }),
    });
    expect(res.status).toBe(401);
    expectNoWrite();
  });

  it.each(['gestionnaire', 'admin'])('accepte le rôle %s', async role => {
    const { status, body } = await push(asRole(role), [personneItem]);
    expect(status).toBe(200);
    expect(body.synced).toBe(1);
    expect(mockPrisma.personne.upsert).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/sync/push : isolation entre familles', () => {
  it("refuse la modification d'une personne d'une autre famille", async () => {
    mockPrisma.personne.findMany.mockResolvedValue([{ id: P1, familleId: AUTRE_FAMILLE }]);
    const { body } = await push(asRole('gestionnaire'), [personneItem]);
    expect(body.results[0].status).toBe('error');
    expect(mockPrisma.personne.upsert).not.toHaveBeenCalled();
  });

  it("refuse la suppression d'une filiation dont l'union est d'une autre famille", async () => {
    mockPrisma.union.findUnique.mockResolvedValue({ familleId: AUTRE_FAMILLE });
    const { body } = await push(asRole('gestionnaire'), [
      { entityType: 'filiation', entityId: P1, operation: 'delete', payload: { unionId: U1 } },
    ]);
    expect(body.results[0].status).toBe('error');
    expect(mockPrisma.filiation.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.syncLog.create).not.toHaveBeenCalled();
  });

  it('refuse la suppression de filiation sans unionId', async () => {
    const { body } = await push(asRole('gestionnaire'), [
      { entityType: 'filiation', entityId: P1, operation: 'delete' },
    ]);
    expect(body.results[0].status).toBe('error');
    expect(mockPrisma.filiation.deleteMany).not.toHaveBeenCalled();
  });

  it("refuse une union qui rattache une personne d'une autre famille", async () => {
    mockPrisma.personne.findMany.mockResolvedValue([
      { id: P1, familleId: FAMILLE },
      { id: P2, familleId: AUTRE_FAMILLE },
    ]);
    const { body } = await push(asRole('gestionnaire'), [
      { entityType: 'union', entityId: U1, operation: 'create', payload: { parentIds: [P1], enfantIds: [P2] } },
    ]);
    expect(body.results[0].status).toBe('error');
    expect(mockPrisma.union.upsert).not.toHaveBeenCalled();
  });

  it('refuse une union qui rattache une personne inexistante', async () => {
    mockPrisma.personne.findMany.mockResolvedValue([{ id: P1, familleId: FAMILLE }]);
    const { body } = await push(asRole('gestionnaire'), [
      { entityType: 'union', entityId: U1, operation: 'create', payload: { parentIds: [P1, P2] } },
    ]);
    expect(body.results[0].status).toBe('error');
    expect(mockPrisma.union.upsert).not.toHaveBeenCalled();
  });

  it('accepte une union dont toutes les personnes sont de la famille', async () => {
    mockPrisma.personne.findMany.mockResolvedValue([
      { id: P1, familleId: FAMILLE },
      { id: P2, familleId: FAMILLE },
    ]);
    const { body } = await push(asRole('gestionnaire'), [
      { entityType: 'union', entityId: U1, operation: 'create', payload: { parentIds: [P1], enfantIds: [P2] } },
    ]);
    expect(body.results[0].status).toBe('ok');
    expect(mockPrisma.union.upsert).toHaveBeenCalledTimes(1);
  });

  it("ne renvoie pas le détail technique d'une erreur interne", async () => {
    mockPrisma.personne.upsert.mockRejectedValue(new Error('P2002 secret db detail'));
    const { body } = await push(asRole('gestionnaire'), [personneItem]);
    expect(body.results[0].status).toBe('error');
    expect(body.results[0].message).not.toContain('secret');
  });
});
