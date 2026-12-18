import { api, bearer, cleanup, createFamille, createPersonne, Famille, prisma } from './helpers';

let f: Famille;
let personneId: string;
beforeAll(async () => {
  f = await createFamille();
  personneId = (await createPersonne(f.adminToken)).id;
});
afterAll(async () => { await cleanup([f]); await prisma.$disconnect(); });

describe('Rôles : arbre (personnes / unions)', () => {
  it.each([
    ['admin', () => f.adminToken, 201],
    ['gestionnaire', () => f.gestToken, 201],
    ['membre', () => f.membreToken, 403],
    ['lecture seule', () => f.viewonlyToken, 403],
  ])('%s → POST /api/personnes = %i', async (_role, tok, status) => {
    const r = await api().post('/api/personnes').set(bearer(tok())).send({ prenoms: 'Test' });
    expect(r.status).toBe(status);
  });

  it.each([
    ['membre', () => f.membreToken],
    ['lecture seule', () => f.viewonlyToken],
  ])('%s ne peut ni modifier ni supprimer une personne', async (_role, tok) => {
    const put = await api().put(`/api/personnes/${personneId}`).set(bearer(tok())).send({ prenoms: 'Pirate' });
    expect(put.status).toBe(403);
    const del = await api().delete(`/api/personnes/${personneId}`).set(bearer(tok()));
    expect(del.status).toBe(403);
  });

  it.each([
    ['admin', () => f.adminToken],
    ['gestionnaire', () => f.gestToken],
    ['membre', () => f.membreToken],
    ['lecture seule', () => f.viewonlyToken],
  ])('%s peut lire l\'arbre', async (_role, tok) => {
    expect((await api().get('/api/personnes').set(bearer(tok()))).status).toBe(200);
    expect((await api().get('/api/unions').set(bearer(tok()))).status).toBe(200);
  });

  it('membre et lecture seule ne peuvent pas créer d\'union', async () => {
    for (const tok of [f.membreToken, f.viewonlyToken]) {
      const r = await api().post('/api/unions').set(bearer(tok)).send({ parentIds: [personneId] });
      expect(r.status).toBe(403);
    }
  });
});

describe('Rôles : gestion des comptes', () => {
  it('un membre ne peut pas créer de compte', async () => {
    const r = await api().post('/api/auth/membres/create').set(bearer(f.membreToken))
      .send({ telephone: '+22600000001', password: 'motdepasse1', nom: 'X', prenom: 'Y' });
    expect(r.status).toBe(403);
  });

  it('le lien lecture seule ne peut pas créer de compte', async () => {
    const r = await api().post('/api/auth/membres/create').set(bearer(f.viewonlyToken))
      .send({ telephone: '+22600000002', password: 'motdepasse1', nom: 'X', prenom: 'Y' });
    expect(r.status).toBe(403);
  });

  it('un membre ne peut pas changer de rôle', async () => {
    const r = await api().patch(`/api/familles/membres/${f.membreUserId}/role`).set(bearer(f.membreToken)).send({ role: 'gestionnaire' });
    expect(r.status).toBe(403);
  });

  it("personne ne peut toucher au rôle de l'admin", async () => {
    const fam = await api().get('/api/familles/current').set(bearer(f.adminToken));
    const adminId = fam.body.membres.find((m: { role: string }) => m.role === 'admin').user.id;
    const r = await api().patch(`/api/familles/membres/${adminId}/role`).set(bearer(f.gestToken)).send({ role: 'membre' });
    expect(r.status).toBe(403);
  });

  it("le rôle 'admin' ne peut pas être attribué", async () => {
    const r = await api().patch(`/api/familles/membres/${f.membreUserId}/role`).set(bearer(f.adminToken)).send({ role: 'admin' });
    expect(r.status).toBe(400);
  });

  it('accès lecture seule : membre et lien lecture seule ne voient pas les identifiants', async () => {
    for (const tok of [f.membreToken, f.viewonlyToken]) {
      expect((await api().get('/api/auth/viewonly-credentials').set(bearer(tok))).status).toBe(403);
      expect((await api().post('/api/auth/viewonly-credentials/regenerate').set(bearer(tok))).status).toBe(403);
    }
    expect((await api().get('/api/auth/viewonly-credentials').set(bearer(f.adminToken))).status).toBe(200);
  });

  it('régénérer le mot de passe lecture seule invalide l\'ancien', async () => {
    const before = await api().get('/api/auth/viewonly-credentials').set(bearer(f.adminToken));
    const regen = await api().post('/api/auth/viewonly-credentials/regenerate').set(bearer(f.adminToken));
    expect(regen.status).toBe(200);
    const old = await api().post('/api/auth/login').send({ familleCode: f.code, username: before.body.viewonlyUsername, password: before.body.viewonlyPassword });
    expect(old.status).toBe(401);
    const neu = await api().post('/api/auth/login').send({ familleCode: f.code, username: regen.body.viewonlyUsername, password: regen.body.viewonlyPassword });
    expect(neu.status).toBe(200);
    expect(neu.body.isViewonly).toBe(true);
  });

  it('régénérer le mot de passe coupe les sessions lecture seule déjà ouvertes', async () => {
    const creds = await api().get('/api/auth/viewonly-credentials').set(bearer(f.adminToken));
    const login = await api().post('/api/auth/login').send({ familleCode: f.code, username: creds.body.viewonlyUsername, password: creds.body.viewonlyPassword });
    const token = login.body.token;
    expect((await api().get('/api/personnes').set(bearer(token))).status).toBe(200);

    await api().post('/api/auth/viewonly-credentials/regenerate').set(bearer(f.adminToken));
    expect((await api().get('/api/personnes').set(bearer(token))).status).toBe(401);
  });

  it('le mot de passe lecture seule est chiffré en base mais lisible par l\'admin', async () => {
    const creds = await api().get('/api/auth/viewonly-credentials').set(bearer(f.adminToken));
    const fam = await prisma.famille.findUniqueOrThrow({ where: { id: f.id } });
    expect(fam.viewonlyPassword).not.toBe(creds.body.viewonlyPassword);
    expect(fam.viewonlyPassword).toMatch(/^enc:v1:/);
    expect(creds.body.viewonlyPassword).toMatch(/^[a-z0-9]{8}$/);
  });

  it('une valeur héritée en clair est chiffrée à la lecture, sans changer le mot de passe', async () => {
    const creds = await api().get('/api/auth/viewonly-credentials').set(bearer(f.adminToken));
    await prisma.famille.update({ where: { id: f.id }, data: { viewonlyPassword: creds.body.viewonlyPassword } });
    const again = await api().get('/api/auth/viewonly-credentials').set(bearer(f.adminToken));
    expect(again.body.viewonlyPassword).toBe(creds.body.viewonlyPassword);
    const fam = await prisma.famille.findUniqueOrThrow({ where: { id: f.id } });
    expect(fam.viewonlyPassword).toMatch(/^enc:v1:/);
  });
});

describe('Confidentialité : personnes "privé"', () => {
  let priveId: string;
  beforeAll(async () => {
    priveId = (await createPersonne(f.adminToken, { prenoms: 'Secret', biographie: 'bio sensible', notes: 'notes sensibles', visibilite: 'prive' })).id;
    // Les tests précédents ont régénéré le mot de passe : nouvelle session lecture seule.
    const creds = await api().get('/api/auth/viewonly-credentials').set(bearer(f.adminToken));
    const login = await api().post('/api/auth/login').send({ familleCode: f.code, username: creds.body.viewonlyUsername, password: creds.body.viewonlyPassword });
    f.viewonlyToken = login.body.token;
  });

  it('gestionnaire voit la biographie', async () => {
    const r = await api().get(`/api/personnes/${priveId}`).set(bearer(f.gestToken));
    expect(r.body.biographie).toBe('bio sensible');
  });

  it.each([
    ['membre', () => f.membreToken],
    ['lecture seule', () => f.viewonlyToken],
  ])('%s ne voit ni biographie ni notes (liste, détail, recherche)', async (_r, tok) => {
    const list = await api().get('/api/personnes').set(bearer(tok()));
    const p = list.body.find((x: { id: string }) => x.id === priveId);
    expect(p).toMatchObject({ prenoms: 'Secret', biographie: null, notes: null });

    const det = await api().get(`/api/personnes/${priveId}`).set(bearer(tok()));
    expect(det.body).toMatchObject({ biographie: null, notes: null });

    const s = await api().get('/api/personnes/search').query({ q: 'Secret' }).set(bearer(tok()));
    expect(s.status).toBe(200);
    expect(s.body).toEqual([expect.objectContaining({ id: priveId, biographie: null, notes: null })]);
  });
});
