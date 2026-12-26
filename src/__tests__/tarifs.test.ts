import { avecPrixAnnuel, departPeriode, estPeriode, finDePeriode } from '../lib/tarifs';

const jour = (d: Date) => d.toISOString().slice(0, 10);

describe('Tarifs', () => {
  it('fait payer 10 mois pour un an, et laisse le gratuit à 0', () => {
    expect(avecPrixAnnuel({ prix: 3000 }).prixAnnuel).toBe(30000);
    expect(avecPrixAnnuel({ prix: 8000 }).prixAnnuel).toBe(80000);
    expect(avecPrixAnnuel({ prix: 0 }).prixAnnuel).toBe(0);
  });

  it("n'accepte que les deux périodes connues", () => {
    expect(estPeriode('mois')).toBe(true);
    expect(estPeriode('annee')).toBe(true);
    expect(estPeriode('an')).toBe(false);
    expect(estPeriode(undefined)).toBe(false);
  });

  it("ajoute un mois ou un an, sans déborder sur le mois d'après", () => {
    expect(jour(finDePeriode(new Date('2026-12-26T10:00:00Z'), 'mois'))).toBe('2027-01-26');
    expect(jour(finDePeriode(new Date('2026-12-26T10:00:00Z'), 'annee'))).toBe('2027-12-26');
    expect(jour(finDePeriode(new Date('2027-01-31T10:00:00Z'), 'mois'))).toBe('2027-02-28');
    expect(jour(finDePeriode(new Date('2028-02-29T10:00:00Z'), 'annee'))).toBe('2029-02-28');
  });

  it('garde les jours déjà payés seulement pour le même plan encore actif', () => {
    const maintenant = new Date('2026-12-26T00:00:00Z');
    const dateFin = new Date('2027-01-10T00:00:00Z');
    const sub = { planId: 'plan_premium', statut: 'actif', dateFin };
    expect(departPeriode(sub, 'plan_premium', maintenant)).toEqual(dateFin);
    expect(departPeriode(sub, 'plan_famille_plus', maintenant)).toEqual(maintenant);
    expect(departPeriode({ ...sub, dateFin: new Date('2026-12-01') }, 'plan_premium', maintenant)).toEqual(maintenant);
    expect(departPeriode({ ...sub, dateFin: null }, 'plan_premium', maintenant)).toEqual(maintenant);
  });
});
