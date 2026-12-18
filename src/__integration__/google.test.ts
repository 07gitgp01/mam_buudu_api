// Connexion / inscription avec Google, de bout en bout (base réelle).
// Le jeton Google est simulé : `verifyIdToken` renvoie le profil encodé dans le jeton.
jest.mock('google-auth-library', () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({
    verifyIdToken: jest.fn(async ({ idToken }: { idToken: string }) => {
      if (!idToken.startsWith('google:')) throw new Error('invalid');
      return { getPayload: () => JSON.parse(idToken.slice('google:'.length)) };
    }),
  })),
}));

import { randomUUID } from 'crypto';
import { api, bearer, prisma } from './helpers';

process.env.GOOGLE_CLIENT_IDS = 'web.test.apps.googleusercontent.com';

const jeton = (email: string, extra: Record<string, unknown> = {}) =>
  'google:' + JSON.stringify({
    sub: randomUUID(), email, email_verified: true, given_name: 'Awa', family_name: 'Diallo', ...extra,
  });

const u = () => randomUUID().slice(0, 8);

const famillesCreees: string[] = [];
afterAll(async () => {
  const membres = await prisma.familleMembre.findMany({
    where: { familleId: { in: famillesCreees } }, select: { userId: true },
  });
  await prisma.famille.deleteMany({ where: { id: { in: famillesCreees } } });
  await prisma.user.deleteMany({ where: { id: { in: membres.map((m) => m.userId) } } });
  await prisma.$disconnect();
});

async function inscrire(email: string, nomFamille = `Diallo ${u()}`) {
  const r = await api().post('/api/auth/register').send({
    nomFamille, email, password: 'motdepasse1', nom: 'Diallo', prenom: 'Awa',
    questionSecrete: 'Village ?', reponseSecrete: 'Bobo',
  });
  if (r.body?.famille?.id) famillesCreees.push(r.body.famille.id);
  return r;
}

describe('Connexion avec Google', () => {
  it('config indique que Google est activé', async () => {
    const r = await api().get('/api/auth/google/config');
    expect(r.body).toEqual({ enabled: true });
  });

  it('lie le compte existant par e-mail (casse ignorée) et ouvre la session', async () => {
    const email = `Awa.${u()}@Test.local`;
    const reg = await inscrire(email);
    expect(reg.status).toBe(201);

    const r = await api().post('/api/auth/google').send({ credential: jeton(email.toLowerCase()) });
    expect(r.status).toBe(200);
    expect(r.body.user.id).toBe(reg.body.user.id);
    expect(r.body.famille.codeUnique).toBe(reg.body.famille.codeUnique);

    const me = await api().get('/api/auth/me').set(bearer(r.body.token));
    expect(me.status).toBe(200);
  });

  it('demande la famille quand le compte en a plusieurs', async () => {
    const email = `multi.${u()}@test.local`;
    const reg = await inscrire(email);
    const autre = await inscrire(`autre.${u()}@test.local`);
    await prisma.familleMembre.create({
      data: { userId: reg.body.user.id, familleId: autre.body.famille.id, role: 'membre' },
    });

    const r = await api().post('/api/auth/google').send({ credential: jeton(email) });
    expect(r.status).toBe(200);
    expect(r.body.needsFamilleChoice).toBe(true);
    expect(r.body.familles).toHaveLength(2);

    const r2 = await api().post('/api/auth/google')
      .send({ credential: jeton(email), familleCode: autre.body.famille.codeUnique });
    expect(r2.status).toBe(200);
    expect(r2.body.famille.id).toBe(autre.body.famille.id);
    expect(r2.body.user.role).toBe('membre');
  });

  it('404 GOOGLE_NO_ACCOUNT si aucun compte, puis inscription avec Google', async () => {
    const email = `nouveau.${u()}@test.local`;
    const r = await api().post('/api/auth/google').send({ credential: jeton(email) });
    expect(r.status).toBe(404);
    expect(r.body.code).toBe('GOOGLE_NO_ACCOUNT');
    expect(r.body.google).toMatchObject({ email, prenom: 'Awa', nom: 'Diallo' });

    const reg = await api().post('/api/auth/google/register')
      .send({ credential: jeton(email), nomFamille: `Famille ${u()}` });
    expect(reg.status).toBe(201);
    famillesCreees.push(reg.body.famille.id);
    expect(reg.body.user.role).toBe('admin');
    expect(reg.body.famille.viewonlyPassword).toBeTruthy();

    const again = await api().post('/api/auth/google/register')
      .send({ credential: jeton(email), nomFamille: 'X' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('GOOGLE_ACCOUNT_EXISTS');

    const login = await api().post('/api/auth/google').send({ credential: jeton(email) });
    expect(login.status).toBe(200);
  });

  it('refuse un e-mail Google non vérifié et un jeton invalide', async () => {
    const email = `nv.${u()}@test.local`;
    await inscrire(email);
    const r = await api().post('/api/auth/google')
      .send({ credential: jeton(email, { email_verified: false }) });
    expect(r.status).toBe(401);

    const bad = await api().post('/api/auth/google').send({ credential: 'x'.repeat(40) });
    expect(bad.status).toBe(401);
  });

  it('refuse un compte suspendu et une famille dont on n’est pas membre', async () => {
    const email = `susp.${u()}@test.local`;
    const reg = await inscrire(email);
    const autre = await inscrire(`a.${u()}@test.local`);

    const r = await api().post('/api/auth/google')
      .send({ credential: jeton(email), familleCode: autre.body.famille.codeUnique });
    expect(r.status).toBe(403);

    await prisma.user.update({ where: { id: reg.body.user.id }, data: { suspended: true } });
    const s = await api().post('/api/auth/google').send({ credential: jeton(email) });
    expect(s.status).toBe(403);
  });
});
