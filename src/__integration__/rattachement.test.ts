import { api, bearer, cleanup, createFamille, createPersonne, Famille } from './helpers';

// Ajouter une personne dont le numéro a déjà un compte.
describe('Numéro déjà utilisé', () => {
  let A: Famille;
  let B: Famille;
  const tel = `+226${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`;
  const mdp = 'motdepasse1';

  const creer = (token: string, data: Record<string, unknown>) =>
    api().post('/api/auth/membres/create').set(bearer(token))
      .send({ telephone: tel, password: 'autremotdepasse', nom: 'Zongo', prenom: 'Issa', role: 'gestionnaire', ...data });
  const membres = async (token: string) =>
    (await api().get('/api/familles/current').set(bearer(token))).body.membres as any[];
  const login = (code: string, password: string) =>
    api().post('/api/auth/login').send({ familleCode: code, telephone: tel, password });

  beforeAll(async () => {
    A = await createFamille('Zongo');
    B = await createFamille('Kabore');
    const r = await creer(A.adminToken, { password: mdp, role: 'membre' });
    expect(r.status).toBe(201);
  });
  afterAll(() => cleanup([A, B]));

  it('demande confirmation, sans donner le nom, si le compte vient d\'une autre famille', async () => {
    const r = await creer(B.adminToken, {});
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('COMPTE_EXISTANT');
    expect(JSON.stringify(r.body)).not.toContain('Issa');
    expect((await membres(B.adminToken)).some(m => m.user.telephone === tel)).toBe(false);
  });

  it('rattache comme gestionnaire, avec son numéro et son mot de passe habituels', async () => {
    const p = await createPersonne(B.adminToken, { prenoms: 'Issa' });
    const r = await creer(B.adminToken, { rattacher: true, personneId: p.id });
    expect(r.status).toBe(200);
    const m = (await membres(B.adminToken)).find(x => x.user.telephone === tel);
    expect(m).toMatchObject({ role: 'gestionnaire', personneId: p.id });

    const ok = await login(B.code, mdp);
    expect(ok.status).toBe(200);
    expect(ok.body.user.role).toBe('gestionnaire');
    expect((await login(B.code, 'autremotdepasse')).status).toBe(401);
    // Son rôle dans l'autre famille ne bouge pas.
    expect((await login(A.code, mdp)).body.user.role).toBe('membre');
  });

  it('passe un membre de la famille en gestionnaire', async () => {
    const r = await creer(A.adminToken, {});
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'DEJA_MEMBRE', membre: { role: 'membre', nouveauRole: 'gestionnaire' } });
    expect((await creer(A.adminToken, { rattacher: true })).status).toBe(200);
    expect((await membres(A.adminToken)).find(x => x.user.telephone === tel).role).toBe('gestionnaire');
  });

  it('ne déplace pas un numéro déjà relié à une autre personne', async () => {
    const p = await createPersonne(B.adminToken, { prenoms: 'Autre' });
    const r = await creer(B.adminToken, { rattacher: true, personneId: p.id });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('NUMERO_AUTRE_PERSONNE');
  });

  it('refuse une personne d\'une autre famille', async () => {
    const p = await createPersonne(B.adminToken, { prenoms: 'Etranger' });
    expect((await creer(A.adminToken, { rattacher: true, personneId: p.id })).status).toBe(404);
  });

  it('ne permet pas de changer son propre rôle', async () => {
    const moi = await login(A.code, mdp);
    const r = await creer(moi.body.token, { rattacher: true, role: 'membre' });
    expect(r.status).toBe(200);
    expect(r.body.membre.role).toBe('gestionnaire');
  });

  it('ne rétrograde pas l\'administrateur, mais peut le relier à sa fiche', async () => {
    const telAdmin = `+226${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`;
    const reg = await api().post('/api/auth/register').send({
      nomFamille: 'Sana', telephone: telAdmin, password: mdp, nom: 'Sana', prenom: 'Ali',
      questionSecrete: 'q', reponseSecrete: 'r',
    });
    try {
      const token = reg.body.token;
      const p = await createPersonne(token, { prenoms: 'Ali' });
      const r = await creer(token, { telephone: telAdmin, rattacher: true, personneId: p.id });
      expect(r.status).toBe(200);
      expect((await membres(token))[0]).toMatchObject({ role: 'admin', personneId: p.id });
    } finally {
      await cleanup([{ id: reg.body.famille.id } as Famille]);
    }
  });

  it('refuse un simple membre', async () => {
    expect((await creer(A.membreToken, { rattacher: true })).status).toBe(403);
  });
});
