import request from 'supertest';
import { randomUUID } from 'crypto';
import app from '../app';
import { prisma } from '../lib/prisma';

export const api = () => request(app);
export { prisma };

export interface Famille {
  id: string;
  code: string;
  adminToken: string;
  gestToken: string;
  membreToken: string;
  membreUserId: string;
  gestUserId: string;
  viewonlyToken: string;
}

let seq = 0;
const uniq = () => `${Date.now().toString(36)}${(seq++).toString(36)}${randomUUID().slice(0, 4)}`;

export const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

async function login(code: string, body: Record<string, string>) {
  const res = await api().post('/api/auth/login').send({ familleCode: code, ...body });
  if (res.status !== 200) throw new Error(`login ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.token as string;
}

/** Crée une famille complète : admin, gestionnaire, membre et accès lecture seule. */
export async function createFamille(nom = 'Ouedraogo'): Promise<Famille> {
  const u = uniq();
  const reg = await api().post('/api/auth/register').send({
    nomFamille: `${nom} ${u}`,
    email: `admin-${u}@test.local`,
    password: 'motdepasse1',
    nom, prenom: 'Admin',
    questionSecrete: 'Village ?', reponseSecrete: 'Koudougou',
  });
  if (reg.status !== 201) throw new Error(`register ${reg.status} ${JSON.stringify(reg.body)}`);
  const adminToken = reg.body.token;
  const code = reg.body.famille.codeUnique;

  const mk = async (role: 'gestionnaire' | 'membre') => {
    const tel = `+226${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`;
    const r = await api().post('/api/auth/membres/create').set(bearer(adminToken))
      .send({ telephone: tel, password: 'motdepasse1', nom, prenom: role, role });
    if (r.status !== 201) throw new Error(`membres/create ${r.status} ${JSON.stringify(r.body)}`);
    return { id: r.body.membre.id as string, token: await login(code, { telephone: tel, password: 'motdepasse1' }) };
  };
  const gest = await mk('gestionnaire');
  const membre = await mk('membre');

  const viewonlyToken = await login(code, {
    username: reg.body.famille.viewonlyUsername, password: reg.body.famille.viewonlyPassword,
  });

  return {
    id: reg.body.famille.id, code, adminToken,
    gestToken: gest.token, gestUserId: gest.id,
    membreToken: membre.token, membreUserId: membre.id,
    viewonlyToken,
  };
}

export async function createPersonne(token: string, data: Record<string, unknown> = {}) {
  const r = await api().post('/api/personnes').set(bearer(token)).send({ prenoms: 'Awa', nomNaissance: 'Sawadogo', sexe: 'F', ...data });
  if (r.status !== 201) throw new Error(`personne ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as { id: string };
}

/** Supprime les familles créées (cascade) et les utilisateurs de test. */
export async function cleanup(familles: Famille[]) {
  const ids = familles.map(f => f.id);
  const membres = await prisma.familleMembre.findMany({ where: { familleId: { in: ids } }, select: { userId: true } });
  await prisma.famille.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: membres.map(m => m.userId) } } });
}
