import { libelleEcheance, palierRappel } from '../lib/rappels';

const fin = new Date('2027-01-22T10:00:00Z');
const le = (iso: string) => new Date(iso);

describe('rappels de fin d\'abonnement', () => {
  it.each([
    ['2027-01-14T23:59:00Z', null],
    ['2027-01-15T00:01:00Z', 7],
    ['2027-01-18T09:00:00Z', 7],   // serveur endormi le jour prévu : rattrapage
    ['2027-01-20T23:00:00Z', 7],
    ['2027-01-21T09:00:00Z', 1],
    ['2027-01-22T09:00:00Z', 1],
    ['2027-01-22T10:00:00Z', null], // terminé
  ])('le %s, palier %s', (maintenant, palier) => {
    expect(palierRappel(fin, le(maintenant))).toBe(palier);
  });

  it('dit la date en clair', () => {
    expect(libelleEcheance(fin, le('2027-01-15T09:00:00Z'))).toBe('le 22 janvier 2027 (dans 7 jours)');
    expect(libelleEcheance(fin, le('2027-01-21T09:00:00Z'))).toBe('demain');
    expect(libelleEcheance(fin, le('2027-01-22T09:00:00Z'))).toBe('aujourd\'hui');
  });
});
