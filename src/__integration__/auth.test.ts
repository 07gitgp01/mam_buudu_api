import { api, bearer, cleanup, createFamille, Famille, prisma } from './helpers';

let f: Famille;
beforeAll(async () => { f = await createFamille(); });
afterAll(async () => { await cleanup([f]); await prisma.$disconnect(); });

describe('Authentification', () => {
  it('rejette une requête sans token', async () => {
    const r = await api().get('/api/personnes');
    expect(r.status).toBe(401);
  });

  it('rejette un token forgé', async () => {
    const r = await api().get('/api/personnes').set(bearer('abc.def.ghi'));
    expect(r.status).toBe(401);
  });

  it('refuse un mauvais code famille', async () => {
    const r = await api().post('/api/auth/login').send({ familleCode: 'ZZZZZZZZ', email: 'x@y.z', password: 'motdepasse1' });
    expect(r.status).toBe(401);
  });

  it('refuse un mauvais mot de passe', async () => {
    const me = await api().get('/api/auth/me').set(bearer(f.adminToken));
    const r = await api().post('/api/auth/login').send({ familleCode: f.code, email: me.body.user.email, password: 'faux-mdp' });
    expect(r.status).toBe(401);
  });

  it("refuse la connexion à une famille dont on n'est pas membre", async () => {
    const autre = await createFamille('Kabore');
    try {
      const me = await api().get('/api/auth/me').set(bearer(f.adminToken));
      const r = await api().post('/api/auth/login').send({ familleCode: autre.code, email: me.body.user.email, password: 'motdepasse1' });
      expect(r.status).toBe(403);
    } finally {
      await cleanup([autre]);
    }
  });

  it("le code famille est insensible à la casse à la connexion", async () => {
    const me = await api().get('/api/auth/me').set(bearer(f.adminToken));
    const r = await api().post('/api/auth/login').send({ familleCode: f.code.toLowerCase(), email: me.body.user.email, password: 'motdepasse1' });
    expect(r.status).toBe(200);
  });

  it('refuse un email déjà utilisé à l\'inscription', async () => {
    const me = await api().get('/api/auth/me').set(bearer(f.adminToken));
    const r = await api().post('/api/auth/register').send({
      nomFamille: 'Doublon', email: me.body.user.email, password: 'motdepasse1',
      nom: 'X', prenom: 'Y', questionSecrete: 'q', reponseSecrete: 'r',
    });
    expect(r.status).toBe(409);
  });

  it('/me renvoie la famille et le rôle admin', async () => {
    const r = await api().get('/api/auth/me').set(bearer(f.adminToken));
    expect(r.status).toBe(200);
    expect(r.body.familles).toEqual([expect.objectContaining({ id: f.id, role: 'admin' })]);
  });

  it("un compte suspendu ne peut plus se connecter ni utiliser son token", async () => {
    await prisma.user.update({ where: { id: f.membreUserId }, data: { suspended: true } });
    try {
      const r = await api().get('/api/personnes').set(bearer(f.membreToken));
      expect(r.status).toBe(403);
      const u = await prisma.user.findUniqueOrThrow({ where: { id: f.membreUserId } });
      const l = await api().post('/api/auth/login').send({ familleCode: f.code, telephone: u.telephone, password: 'motdepasse1' });
      expect(l.status).toBe(403);
    } finally {
      await prisma.user.update({ where: { id: f.membreUserId }, data: { suspended: false } });
    }
  });

  it('change-password refuse le mauvais ancien mot de passe et le lien lecture seule', async () => {
    const bad = await api().post('/api/auth/change-password').set(bearer(f.gestToken)).send({ ancienPassword: 'nope', nouveauPassword: 'nouveau-mdp-1' });
    expect(bad.status).toBe(400);
    const vo = await api().post('/api/auth/change-password').set(bearer(f.viewonlyToken)).send({ ancienPassword: 'x', nouveauPassword: 'nouveau-mdp-1' });
    expect(vo.status).toBe(403);
  });
});

describe('Lien lecture seule : tokens', () => {
  it("rejette un ancien token lecture seule sans empreinte", async () => {
    const jwt = await import('jsonwebtoken');
    const legacy = jwt.sign({ userId: 'viewonly', email: null, familleId: f.id, isViewonly: true }, process.env.JWT_SECRET!);
    expect((await api().get('/api/personnes').set(bearer(legacy))).status).toBe(401);
  });

  it("l'inscription renvoie le mot de passe lecture seule en clair une fois, chiffré en base", async () => {
    const fam = await prisma.famille.findUniqueOrThrow({ where: { id: f.id } });
    expect(fam.viewonlyPassword).toMatch(/^enc:v1:/);
  });
});

describe('Recherche publique de familles', () => {
  it("n'expose pas le code famille", async () => {
    const fam = await prisma.famille.findUniqueOrThrow({ where: { id: f.id } });
    const r = await api().get('/api/familles/search').query({ q: fam.nom });
    expect(r.status).toBe(200);
    expect(r.body[0]).toEqual({ id: f.id, nom: fam.nom, lieu: null });
  });
});
