import { randomUUID } from 'crypto';
import { api, bearer, cleanup, createFamille, createPersonne, Famille, prisma } from './helpers';

// Deux familles A et B : rien de B ne doit être lisible ni modifiable depuis A.
let A: Famille, B: Famille;
let pA: string, pA2: string, pB: string, pB2: string, unionB: string, unionA: string;

beforeAll(async () => {
  [A, B] = await Promise.all([createFamille('Ouedraogo'), createFamille('Kabore')]);
  pA = (await createPersonne(A.adminToken, { prenoms: 'Issa' })).id;
  pA2 = (await createPersonne(A.adminToken, { prenoms: 'Mariam' })).id;
  pB = (await createPersonne(B.adminToken, { prenoms: 'Boukary' })).id;
  pB2 = (await createPersonne(B.adminToken, { prenoms: 'Salif' })).id;
  const uB = await api().post('/api/unions').set(bearer(B.adminToken)).send({ parentIds: [pB], enfantIds: [pB2] });
  unionB = uB.body.id;
  const uA = await api().post('/api/unions').set(bearer(A.adminToken)).send({ parentIds: [pA] });
  unionA = uA.body.id;
});
afterAll(async () => { await cleanup([A, B]); await prisma.$disconnect(); });

describe('Isolation entre familles : lecture', () => {
  it('la liste ne contient que les personnes de sa famille', async () => {
    const r = await api().get('/api/personnes').set(bearer(A.adminToken));
    const ids = r.body.map((p: { id: string }) => p.id);
    expect(ids).toEqual(expect.arrayContaining([pA, pA2]));
    expect(ids).not.toContain(pB);
  });

  it.each([
    ['admin', () => A.adminToken],
    ['lecture seule', () => A.viewonlyToken],
  ])('%s de A : personne/union de B = 404', async (_r, tok) => {
    expect((await api().get(`/api/personnes/${pB}`).set(bearer(tok()))).status).toBe(404);
    expect((await api().get(`/api/unions/${unionB}`).set(bearer(tok()))).status).toBe(404);
  });

  it('la recherche ne remonte pas les personnes de B', async () => {
    const r = await api().get('/api/personnes/search').query({ q: 'Boukary' }).set(bearer(A.adminToken));
    expect(r.status).toBe(200);
    expect(r.body).toEqual([]);
  });

  it('un token de A ne donne pas accès à B même avec un autre familleId', async () => {
    // familleId est dans le token signé : impossible de le changer sans la clé.
    const r = await api().get('/api/familles/current').set(bearer(A.adminToken));
    expect(r.body.id).toBe(A.id);
  });
});

describe('Isolation entre familles : écriture', () => {
  it('A ne peut pas modifier ni supprimer une personne de B', async () => {
    expect((await api().put(`/api/personnes/${pB}`).set(bearer(A.adminToken)).send({ prenoms: 'Pirate' })).status).toBe(404);
    expect((await api().delete(`/api/personnes/${pB}`).set(bearer(A.adminToken))).status).toBe(404);
    const p = await prisma.personne.findUniqueOrThrow({ where: { id: pB } });
    expect(p.prenoms).toBe('Boukary');
  });

  it('A ne peut pas créer une union avec une personne de B', async () => {
    const r = await api().post('/api/unions').set(bearer(A.adminToken)).send({ parentIds: [pA, pB] });
    expect(r.status).toBe(403);
  });

  it('A ne peut pas rattacher une personne de B à sa propre union (PUT)', async () => {
    const r = await api().put(`/api/unions/${unionA}`).set(bearer(A.adminToken)).send({ parentIds: [pA, pB], enfantIds: [pB2] });
    expect(r.status).toBe(403);
    const n = await prisma.unionParticipant.count({ where: { unionId: unionA, personneId: pB } });
    expect(n).toBe(0);
  });

  it('A ne peut pas ajouter un enfant de B à sa propre union', async () => {
    const r = await api().post(`/api/unions/${unionA}/enfants`).set(bearer(A.adminToken)).send({ enfantId: pB2 });
    expect(r.status).toBe(403);
  });

  it("A ne peut pas supprimer une filiation dans une union de B", async () => {
    const r = await api().delete(`/api/unions/${unionB}/enfants/${pB2}`).set(bearer(A.adminToken));
    expect(r.status).toBe(404);
    const n = await prisma.filiation.count({ where: { unionId: unionB, enfantId: pB2 } });
    expect(n).toBe(1);
  });

  it('A ne peut pas modifier ni supprimer une union de B', async () => {
    expect((await api().put(`/api/unions/${unionB}`).set(bearer(A.adminToken)).send({ notes: 'x' })).status).toBe(404);
    expect((await api().delete(`/api/unions/${unionB}`).set(bearer(A.adminToken))).status).toBe(404);
  });

  it("A ne peut pas lier un compte à une personne de B", async () => {
    const r = await api().post('/api/auth/membres/create').set(bearer(A.adminToken))
      .send({ telephone: `+2267${Date.now().toString().slice(-7)}`, password: 'motdepasse1', nom: 'X', prenom: 'Y', personneId: pB });
    expect(r.status).toBe(404);
  });

  it("A ne peut pas changer le rôle d'un membre de B", async () => {
    const r = await api().patch(`/api/familles/membres/${B.membreUserId}/role`).set(bearer(A.adminToken)).send({ role: 'gestionnaire' });
    expect(r.status).toBe(404);
  });

  it("réutiliser l'UUID d'une personne de B à la création ne l'écrase pas", async () => {
    const r = await api().post('/api/personnes').set(bearer(A.adminToken)).send({ id: pB, prenoms: 'Pirate' });
    expect(r.status).toBe(409);
    const p = await prisma.personne.findUniqueOrThrow({ where: { id: pB } });
    expect(p.familleId).toBe(B.id);
  });

  it('un id inconnu renvoie 404', async () => {
    expect((await api().get(`/api/personnes/${randomUUID()}`).set(bearer(A.adminToken))).status).toBe(404);
  });
});
