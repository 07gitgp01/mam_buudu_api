const MOIS = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
];

/** « le 2 janvier 2010 », « en mars 1955 » ou « en 1950 », selon la précision connue. */
export function dateEnFrancais(date: string): string {
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(date);
  if (!m) return `le ${date}`;
  const mois = m[2] ? MOIS[Number(m[2]) - 1] : undefined;
  if (!mois) return `en ${m[1]}`;
  if (!m[3]) return `en ${mois} ${m[1]}`;
  const jour = Number(m[3]);
  return `le ${jour === 1 ? '1er' : jour} ${mois} ${m[1]}`;
}
