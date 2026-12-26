import { api, bearer, cleanup, createFamille, Famille, prisma } from './helpers';
import { seedPlans } from '../lib/quota';

// Paiement mensuel et annuel, CinetPay simulé.
let f: Famille;
const fetchReel = global.fetch;
const envois: any[] = [];

beforeAll(async () => {
  process.env.CINETPAY_API_KEY = 'cle-de-test';
  process.env.CINETPAY_SITE_ID = 'site-de-test';
  global.fetch = (async (url: any, init: any) => {
    const verification = String(url).endsWith('/check');
    if (!verification) envois.push(JSON.parse(init.body));
    return {
      json: async () => verification
        ? { code: '00', data: { status: 'ACCEPTED' } }
        : { code: '201', data: { payment_url: 'https://paiement.test' } },
    };
  }) as any;
  await seedPlans();
  f = await createFamille();
});
afterAll(async () => {
  global.fetch = fetchReel;
  delete process.env.CINETPAY_API_KEY;
  delete process.env.CINETPAY_SITE_ID;
  await cleanup([f]);
  await prisma.$disconnect();
});

const checkout = (body: object) =>
  api().post('/api/subscription/checkout').set(bearer(f.adminToken)).send(body);
const webhook = (id: string) => api().post('/api/subscription/webhook').send({ cpm_trans_id: id });
const jours = (d: Date | null) => Math.round((d!.getTime() - Date.now()) / 86_400_000);
const abonnement = () => prisma.subscription.findUniqueOrThrow({ where: { familleId: f.id } });

describe('Abonnement', () => {
  it('expose le prix annuel de chaque plan', async () => {
    const res = await api().get('/api/subscription/plans');
    const premium = res.body.find((p: any) => p.id === 'plan_premium');
    expect(premium).toMatchObject({ prix: 3000, prixAnnuel: 30000 });
  });

  it('refuse une période inconnue', async () => {
    expect((await checkout({ planId: 'plan_premium', periode: 'siecle' })).status).toBe(400);
  });

  it('sans période, reste au mois', async () => {
    const res = await checkout({ planId: 'plan_premium' });
    expect(res.status).toBe(200);
    expect(envois.at(-1).amount).toBe(3000);
    await webhook(res.body.transactionId);
    const n = jours((await abonnement()).dateFin);
    expect(n).toBeGreaterThanOrEqual(28);
    expect(n).toBeLessThanOrEqual(31);
  });

  it("à l'année : 10 mois payés, 12 ajoutés au temps restant, une seule fois", async () => {
    const avant = jours((await abonnement()).dateFin);
    const res = await checkout({ planId: 'plan_premium', periode: 'annee' });
    expect(envois.at(-1).amount).toBe(30000);
    await Promise.all([webhook(res.body.transactionId), webhook(res.body.transactionId)]);
    await webhook(res.body.transactionId);
    const ajout = jours((await abonnement()).dateFin) - avant;
    expect(ajout).toBeGreaterThanOrEqual(365);
    expect(ajout).toBeLessThanOrEqual(366);
  });

  it('au redémarrage, garde les plans modifiés ou supprimés par le superadmin', async () => {
    const plus = await prisma.plan.findUniqueOrThrow({ where: { id: 'plan_famille_plus' } });
    await prisma.plan.update({ where: { id: 'plan_premium' }, data: { prix: 3500 } });
    await prisma.plan.delete({ where: { id: plus.id } });
    try {
      await seedPlans();
      expect((await prisma.plan.findUniqueOrThrow({ where: { id: 'plan_premium' } })).prix).toBe(3500);
      expect(await prisma.plan.findUnique({ where: { id: plus.id } })).toBeNull();
      expect(await prisma.plan.findUnique({ where: { id: 'plan_gratuit' } })).not.toBeNull();
    } finally {
      await prisma.plan.update({ where: { id: 'plan_premium' }, data: { prix: 3000 } });
      await prisma.plan.create({ data: { ...plus, features: plus.features as string[] } });
    }
  });
});
