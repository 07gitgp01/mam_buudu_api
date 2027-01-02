// Jours avant la fin où un rappel part, du plus proche au plus lointain.
export const PALIERS_RAPPEL = [1, 7];

const jourUtc = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

/** Jours de calendrier restants (UTC, soit l'heure du Burkina Faso). */
export function joursRestants(dateFin: Date, maintenant: Date): number {
  return Math.round((jourUtc(dateFin) - jourUtc(maintenant)) / 86_400_000);
}

/**
 * Palier à envoyer maintenant, ou null. Si le serveur dormait le jour prévu, le
 * rappel part à la vérification suivante, et seul le palier le plus proche compte.
 */
export function palierRappel(dateFin: Date, maintenant: Date): number | null {
  if (dateFin <= maintenant) return null;
  const jours = joursRestants(dateFin, maintenant);
  return PALIERS_RAPPEL.find(p => jours <= p) ?? null;
}

/** « aujourd'hui », « demain » ou « le 22 janvier 2027 (dans 7 jours) ». */
export function libelleEcheance(dateFin: Date, maintenant: Date): string {
  const jours = joursRestants(dateFin, maintenant);
  if (jours <= 0) return 'aujourd\'hui';
  if (jours === 1) return 'demain';
  const date = dateFin.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return `le ${date} (dans ${jours} jours)`;
}
