import cron from 'node-cron';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { sendEmail, tplFinAbonnement } from '../lib/mailer';
import { notifyAdmins } from '../lib/notifications';
import { FREE_LIMIT } from '../lib/quota';
import { joursRestants, libelleEcheance, palierRappel, PALIERS_RAPPEL } from '../lib/rappels';

const JOUR_MS = 86_400_000;

/** Rien ne part vers les familles tant que cet interrupteur n'est pas activé. */
const rappelsActifs = () => process.env.RAPPEL_ABONNEMENT_ACTIF === 'true';

/** Réserve le rappel. Faux s'il est déjà parti pour cette échéance et ce palier. */
async function reserver(subscriptionId: string, dateFin: Date, palier: number): Promise<boolean> {
  try {
    await prisma.rappelAbonnement.create({ data: { subscriptionId, dateFin, palier } });
    return true;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return false;
    throw err;
  }
}

/**
 * Prévient les admins des familles dont l'abonnement payant se termine bientôt.
 * Peut être relancée sans risque : chaque rappel ne part qu'une fois.
 * Retourne le nombre de familles prévenues (ou à prévenir si l'envoi est désactivé).
 */
export async function verifierFinsAbonnement(maintenant = new Date()): Promise<number> {
  const horizon = new Date(maintenant.getTime() + (Math.max(...PALIERS_RAPPEL) + 1) * JOUR_MS);
  const abonnements = await prisma.subscription.findMany({
    where: {
      statut:  'actif',
      dateFin: { gt: maintenant, lt: horizon },
      plan:    { prix: { gt: 0 } },
      famille: { statut: 'actif' },
    },
    include: {
      plan:    true,
      rappels: true,
      famille: { include: { membres: { where: { role: 'admin' }, include: { user: true } } } },
    },
  });

  const actif = rappelsActifs();
  let total = 0;

  for (const sub of abonnements) {
    try {
      const dateFin = sub.dateFin!;
      const palier  = palierRappel(dateFin, maintenant);
      if (palier === null) continue;
      if (sub.rappels.some(r => r.palier === palier && r.dateFin.getTime() === dateFin.getTime())) continue;
      if (!actif) { total++; continue; }
      if (!(await reserver(sub.id, dateFin, palier))) continue;
      total++;

      const echeance = libelleEcheance(dateFin, maintenant);
      await notifyAdmins(sub.familleId, {
        type:    'fin_abonnement',
        titre:   'Votre abonnement se termine bientôt',
        message: `Le plan "${sub.plan.label}" se termine ${echeance}. Prolongez-le pour le garder.`,
        data:    { planId: sub.planId, dateFin: dateFin.toISOString(), joursRestants: joursRestants(dateFin, maintenant) },
        url:     '/app/admin',
      });

      const site = process.env.FRONTEND_URL ?? 'https://07gitgp01.github.io/mam_buudu_web';
      for (const { user } of sub.famille.membres) {
        if (!user.email || user.suspended) continue;
        await sendEmail({
          to:      user.email,
          subject: `Votre abonnement Mam Buudu se termine ${echeance}`,
          html:    tplFinAbonnement({
            nom:            `${user.prenom} ${user.nom}`,
            nomFamille:     sub.famille.nom,
            plan:           sub.plan.label,
            echeance,
            limiteGratuite: FREE_LIMIT,
            lien:           `${site}/app/admin`,
          }),
        });
      }
    } catch (err) {
      logger.error({ err, subscriptionId: sub.id }, '[cron] rappel d\'abonnement échoué');
    }
  }

  logger.info({ total, envoiActif: actif }, '[cron] rappels de fin d\'abonnement');
  return total;
}

/** Au démarrage (l'hébergement gratuit endort le serveur) puis chaque jour à 9 h. */
export function startRappelsAbonnement(): void {
  const lancer = () => {
    verifierFinsAbonnement().catch(err => logger.error({ err }, '[cron] erreur rappels d\'abonnement'));
  };
  cron.schedule('0 9 * * *', lancer);
  lancer();
}
