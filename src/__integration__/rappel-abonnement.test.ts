import { cleanup, createFamille, Famille, prisma } from './helpers';
import { seedPlans } from '../lib/quota';

const envois: { to: string; subject: string; html: string }[] = [];
jest.mock('../lib/mailer', () => ({
  ...jest.requireActual('../lib/mailer'),
  sendEmail: async (o: any) => { envois.push(o); return true; },
}));
import { verifierFinsAbonnement } from '../cron/abonnements';

const JOUR = 86_400_000;
const maintenant = new Date('2027-01-15T09:00:00Z');
const plusTard = (jours: number) => new Date(maintenant.getTime() + jours * JOUR);
let f: Famille;

const abonner = (dateFin: Date | null, planId = 'plan_premium') =>
  prisma.subscription.upsert({
    where:  { familleId: f.id },
    create: { familleId: f.id, planId, dateDebut: maintenant, dateFin },
    update: { planId, dateFin },
  });
const notifs = () => prisma.notification.findMany({ where: { familleId: f.id, type: 'fin_abonnement' } });
const mails = () => envois.length;

beforeAll(async () => {
  await seedPlans();
  f = await createFamille();
  envois.length = 0;
});
afterEach(() => { delete process.env.RAPPEL_ABONNEMENT_ACTIF; });
afterAll(async () => {
  await cleanup([f]);
  await prisma.$disconnect();
});

describe('Rappel de fin d\'abonnement', () => {
  it('désactivé par défaut : compte sans rien envoyer ni réserver', async () => {
    await abonner(plusTard(7));
    expect(await verifierFinsAbonnement(maintenant)).toBe(1);
    expect(mails()).toBe(0);
    expect(await notifs()).toHaveLength(0);
    expect(await prisma.rappelAbonnement.count()).toBe(0);
  });

  it('activé : prévient l\'admin seulement, une fois malgré des passages simultanés', async () => {
    process.env.RAPPEL_ABONNEMENT_ACTIF = 'true';
    await Promise.all([verifierFinsAbonnement(maintenant), verifierFinsAbonnement(maintenant)]);
    await verifierFinsAbonnement(plusTard(1));
    expect(mails()).toBe(1);
    expect(envois[0].to).toMatch(/^admin-/);
    expect(envois[0].subject).toContain('22 janvier 2027');
    expect(envois[0].html).toContain('/app/admin');
    const n = await notifs();
    expect(n).toHaveLength(1);
    expect([f.membreUserId, f.gestUserId]).not.toContain(n[0].userId);
  });

  it('ne repart pas si l\'admin a supprimé la notification', async () => {
    process.env.RAPPEL_ABONNEMENT_ACTIF = 'true';
    await prisma.notification.deleteMany({ where: { familleId: f.id } });
    expect(await verifierFinsAbonnement(maintenant)).toBe(0);
  });

  it('dernier rappel la veille, puis de nouveaux rappels après renouvellement', async () => {
    process.env.RAPPEL_ABONNEMENT_ACTIF = 'true';
    await verifierFinsAbonnement(plusTard(6));
    expect(envois.at(-1)!.subject).toContain('demain');
    await abonner(plusTard(37));
    expect(await verifierFinsAbonnement(plusTard(7))).toBe(0);
    expect(await verifierFinsAbonnement(plusTard(30))).toBe(1);
  });

  it('ignore le plan gratuit, sans échéance, terminé ou famille suspendue', async () => {
    process.env.RAPPEL_ABONNEMENT_ACTIF = 'true';
    const avant = mails();
    await abonner(plusTard(5), 'plan_gratuit');
    await verifierFinsAbonnement(maintenant);
    await abonner(null);
    await verifierFinsAbonnement(maintenant);
    await abonner(plusTard(-1));
    await verifierFinsAbonnement(maintenant);
    await abonner(plusTard(5));
    await prisma.famille.update({ where: { id: f.id }, data: { statut: 'suspendu' } });
    await verifierFinsAbonnement(maintenant);
    expect(mails()).toBe(avant);
  });
});
