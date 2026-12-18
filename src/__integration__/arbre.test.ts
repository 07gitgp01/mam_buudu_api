import { api, bearer, cleanup, createFamille, createPersonne, Famille, prisma } from './helpers';

// Parcours gestionnaire : membre, enfant, union (y compris polygamie).
let f: Famille;
beforeAll(async () => { f = await createFamille(); });
afterAll(async () => { await cleanup([f]); await prisma.$disconnect(); });

describe('Parcours arbre', () => {
  it('crée, modifie, lit et supprime une personne', async () => {
    const p = await createPersonne(f.gestToken, { dateNaissance: '1950', lieuNaissance: 'Ouahigouya' });
    const put = await api().put(`/api/personnes/${p.id}`).set(bearer(f.gestToken)).send({ prenoms: 'Awa Mariam', dateDeces: '2020-03' });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ prenoms: 'Awa Mariam', dateDeces: '2020-03', lieuNaissance: 'Ouahigouya' });
    const del = await api().delete(`/api/personnes/${p.id}`).set(bearer(f.gestToken));
    expect(del.status).toBe(200);
    expect((await api().get(`/api/personnes/${p.id}`).set(bearer(f.gestToken))).status).toBe(404);
  });

  it('valide les champs (sexe, photoUrl)', async () => {
    expect((await api().post('/api/personnes').set(bearer(f.adminToken)).send({ sexe: 'X' })).status).toBe(400);
    expect((await api().post('/api/personnes').set(bearer(f.adminToken)).send({ photoUrl: 'pas-une-url' })).status).toBe(400);
  });

  it('polygamie : un homme, deux épouses, des enfants dans chaque union', async () => {
    const mari = await createPersonne(f.adminToken, { prenoms: 'Boureima', sexe: 'M' });
    const e1 = await createPersonne(f.adminToken, { prenoms: 'Fatimata' });
    const e2 = await createPersonne(f.adminToken, { prenoms: 'Rasmata' });
    const k1 = await createPersonne(f.adminToken, { prenoms: 'Enfant1' });
    const k2 = await createPersonne(f.adminToken, { prenoms: 'Enfant2' });
    const k3 = await createPersonne(f.adminToken, { prenoms: 'Enfant3' });

    const u1 = await api().post('/api/unions').set(bearer(f.adminToken)).send({ type: 'mariage', parentIds: [mari.id, e1.id], enfantIds: [k1.id] });
    const u2 = await api().post('/api/unions').set(bearer(f.adminToken)).send({ type: 'mariage', parentIds: [mari.id, e2.id], enfantIds: [k2.id] });
    expect(u1.status).toBe(201);
    expect(u2.status).toBe(201);

    const add = await api().post(`/api/unions/${u2.body.id}/enfants`).set(bearer(f.adminToken)).send({ enfantId: k3.id, ordreNaissance: 1 });
    expect(add.status).toBe(201);
    const dup = await api().post(`/api/unions/${u2.body.id}/enfants`).set(bearer(f.adminToken)).send({ enfantId: k3.id });
    expect(dup.status).toBe(409);

    const det = await api().get(`/api/personnes/${mari.id}`).set(bearer(f.membreToken));
    expect(det.status).toBe(200);
    expect(det.body.unionParticipants).toHaveLength(2);

    const u2get = await api().get(`/api/unions/${u2.body.id}`).set(bearer(f.viewonlyToken));
    expect(u2get.body.filiations.map((x: { enfantId: string }) => x.enfantId).sort()).toEqual([k2.id, k3.id].sort());

    const rm = await api().delete(`/api/unions/${u2.body.id}/enfants/${k3.id}`).set(bearer(f.adminToken));
    expect(rm.status).toBe(200);

    // Remplacement des participants via PUT
    const put = await api().put(`/api/unions/${u1.body.id}`).set(bearer(f.adminToken)).send({ parentIds: [mari.id, e1.id], enfantIds: [k1.id, k3.id] });
    expect(put.status).toBe(200);
    expect(put.body.filiations).toHaveLength(2);
  });

  it('refuse une union sans participant ou avec plus de 2 parents', async () => {
    const a = await createPersonne(f.adminToken);
    const b = await createPersonne(f.adminToken);
    const c = await createPersonne(f.adminToken);
    expect((await api().post('/api/unions').set(bearer(f.adminToken)).send({ parentIds: [] })).status).toBe(400);
    expect((await api().post('/api/unions').set(bearer(f.adminToken)).send({ parentIds: [a.id, b.id, c.id] })).status).toBe(400);
  });

  it('supprimer une personne retire ses liens d\'union', async () => {
    const a = await createPersonne(f.adminToken);
    const b = await createPersonne(f.adminToken);
    const u = await api().post('/api/unions').set(bearer(f.adminToken)).send({ parentIds: [a.id, b.id] });
    await api().delete(`/api/personnes/${b.id}`).set(bearer(f.adminToken));
    const g = await api().get(`/api/unions/${u.body.id}`).set(bearer(f.adminToken));
    expect(g.body.participants).toHaveLength(1);
  });
});
