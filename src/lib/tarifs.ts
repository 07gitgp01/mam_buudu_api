// Règle de l'offre annuelle : on paie ce nombre de mois et on en reçoit 12.
// Seul endroit à changer : le web, l'app et le paiement lisent tous `prixAnnuel`.
export const MOIS_PAYES_PAR_AN = 10;

export type Periode = 'mois' | 'annee';

export function estPeriode(valeur: unknown): valeur is Periode {
  return valeur === 'mois' || valeur === 'annee';
}

export function prixAnnuel(prixMensuel: number): number {
  return prixMensuel * MOIS_PAYES_PAR_AN;
}

export function avecPrixAnnuel<T extends { prix: number }>(plan: T): T & { prixAnnuel: number } {
  return { ...plan, prixAnnuel: prixAnnuel(plan.prix) };
}

/** Fin de la période payée, en restant dans le mois visé (31 janvier + 1 mois = 28 ou 29 février). */
export function finDePeriode(depart: Date, periode: Periode): Date {
  const mois = periode === 'annee' ? 12 : 1;
  const fin = new Date(depart);
  const jour = fin.getUTCDate();
  fin.setUTCDate(1);
  fin.setUTCMonth(fin.getUTCMonth() + mois);
  const dernierJour = new Date(Date.UTC(fin.getUTCFullYear(), fin.getUTCMonth() + 1, 0)).getUTCDate();
  fin.setUTCDate(Math.min(jour, dernierJour));
  return fin;
}

/**
 * Point de départ de la nouvelle période. Si la famille prolonge le même plan
 * avant son échéance, les jours déjà payés sont conservés.
 */
export function departPeriode(
  sub: { planId: string; statut: string; dateFin: Date | null },
  planId: string,
  maintenant = new Date(),
): Date {
  const enCours = sub.statut === 'actif' && sub.planId === planId && sub.dateFin && sub.dateFin > maintenant;
  return enCours ? sub.dateFin! : maintenant;
}
