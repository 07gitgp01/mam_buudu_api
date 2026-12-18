import { generateSuperAdminToken } from '../middleware/superadmin';
import { api, bearer, cleanup, createFamille, Famille, prisma } from './helpers';

let f: Famille;
let saId: string;
beforeAll(async () => {
  f = await createFamille();
  const sa = await prisma.user.create({
    data: { email: `sa-${Date.now()}@test.dev`, passwordHash: 'x', nom: 'Super', prenom: 'Admin', platformRole: 'superadmin' },
  });
  saId = sa.id;
});
afterAll(async () => {
  await prisma.user.delete({ where: { id: saId } }).catch(() => {});
  await cleanup([f]);
  await prisma.$disconnect();
});

describe('Superadmin', () => {
  it("un token famille (même admin) n'ouvre pas l'espace superadmin", async () => {
    expect((await api().get('/api/superadmin/stats').set(bearer(f.adminToken))).status).toBe(403);
  });

  it('un superadmin actif y accède', async () => {
    const r = await api().get('/api/superadmin/stats').set(bearer(generateSuperAdminToken(saId, 'superadmin')));
    expect(r.status).toBe(200);
  });

  it('un superadmin suspendu perd l\'accès immédiatement', async () => {
    const token = generateSuperAdminToken(saId, 'superadmin');
    await prisma.user.update({ where: { id: saId }, data: { suspended: true } });
    expect((await api().get('/api/superadmin/stats').set(bearer(token))).status).toBe(403);
  });
});
