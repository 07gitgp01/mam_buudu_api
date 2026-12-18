import { randomUUID } from 'crypto';
import { api, bearer, cleanup, createFamille, createPersonne, Famille, prisma } from './helpers';

let A: Famille, B: Famille;
let pA: string, pB: string, storyB: string;

beforeAll(async () => {
  [A, B] = await Promise.all([createFamille('Ouedraogo'), createFamille('Kabore')]);
  pA = (await createPersonne(A.adminToken, { prenoms: 'Issa', visibilite: 'prive', biographie: 'secret' })).id;
  pB = (await createPersonne(B.adminToken, { prenoms: 'Boukary' })).id;
  const s = await api().post('/api/stories').set(bearer(B.membreToken)).send({ caption: 'Fête au village' });
  if (s.status !== 201) throw new Error(`story ${s.status} ${JSON.stringify(s.body)}`);
  storyB = s.body.id;
});
afterAll(async () => { await cleanup([A, B]); await prisma.$disconnect(); });

const pushItem = (entityType: string, entityId: string, operation: string, payload?: object) =>
  ({ items: [{ entityType, entityId, operation, payload, clientTimestamp: new Date().toISOString() }] });

describe('Synchro mobile (/api/sync)', () => {
  it.each([
    ['membre', () => A.membreToken],
    ['lecture seule', () => A.viewonlyToken],
  ])('%s ne peut pas modifier l\'arbre via /sync/push', async (_r, tok) => {
    const r = await api().post('/api/sync/push').set(bearer(tok()))
      .send(pushItem('personne', pA, 'update', { prenoms: 'Pirate' }));
    expect(r.status).toBe(403);
    const p = await prisma.personne.findUniqueOrThrow({ where: { id: pA } });
    expect(p.prenoms).toBe('Issa');
  });

  it("un gestionnaire ne peut pas créer d'union avec une personne d'une autre famille", async () => {
    const uid = randomUUID();
    const r = await api().post('/api/sync/push').set(bearer(A.gestToken))
      .send(pushItem('union', uid, 'create', { parentIds: [pA, pB] }));
    expect(r.status).toBe(200);
    expect(r.body.results[0].status).toBe('error');
    expect(await prisma.unionParticipant.count({ where: { personneId: pB, unionId: uid } })).toBe(0);
  });

  it('pull masque la biographie privée pour un membre', async () => {
    const r = await api().get('/api/sync/pull').set(bearer(A.membreToken));
    expect(r.status).toBe(200);
    const p = r.body.personnes.find((x: { id: string }) => x.id === pA);
    expect(p.biographie).toBeNull();
    expect(r.body.personnes.map((x: { id: string }) => x.id)).not.toContain(pB);
  });
});

describe('Stories : isolation entre familles', () => {
  it("A ne voit pas les stories de B", async () => {
    const r = await api().get('/api/stories').set(bearer(A.adminToken));
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain(storyB);
  });

  it("A ne peut ni réagir, ni commenter, ni lire les commentaires d'une story de B", async () => {
    expect((await api().post(`/api/stories/${storyB}/react`).set(bearer(A.adminToken)).send({ emoji: '❤️' })).status).toBe(404);
    expect((await api().post(`/api/stories/${storyB}/comments`).set(bearer(A.adminToken)).send({ content: 'spam' })).status).toBe(404);
    expect((await api().get(`/api/stories/${storyB}/comments`).set(bearer(A.adminToken))).status).toBe(404);
    expect((await api().post(`/api/stories/${storyB}/view`).set(bearer(A.adminToken))).status).toBe(404);
    expect(await prisma.storyComment.count({ where: { storyId: storyB } })).toBe(0);
    expect(await prisma.storyReaction.count({ where: { storyId: storyB } })).toBe(0);
  });

  it('B peut réagir et commenter sa propre story', async () => {
    expect((await api().post(`/api/stories/${storyB}/react`).set(bearer(B.adminToken)).send({ emoji: '❤️' })).status).toBe(204);
    expect((await api().post(`/api/stories/${storyB}/comments`).set(bearer(B.adminToken)).send({ content: 'Bravo' })).status).toBe(201);
  });

  it('le lien lecture seule ne peut pas publier de story', async () => {
    expect((await api().post('/api/stories').set(bearer(B.viewonlyToken)).send({ caption: 'x' })).status).toBe(403);
  });
});
