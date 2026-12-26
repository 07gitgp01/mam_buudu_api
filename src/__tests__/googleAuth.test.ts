const verifyIdToken = jest.fn();
jest.mock('google-auth-library', () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({ verifyIdToken })),
}));

import {
  verifyGoogleCredential, choisirFamille, getGoogleClientIds, GoogleAuthError, MembershipInfo,
} from '../lib/googleAuth';

function ticket(payload: Record<string, unknown>) {
  return { getPayload: () => payload };
}

describe('getGoogleClientIds', () => {
  afterEach(() => { delete process.env.GOOGLE_CLIENT_IDS; delete process.env.GOOGLE_CLIENT_ID; });

  it('lit une liste séparée par des virgules', () => {
    process.env.GOOGLE_CLIENT_IDS = ' web.apps , ios.apps ,';
    expect(getGoogleClientIds()).toEqual(['web.apps', 'ios.apps']);
  });

  it('accepte GOOGLE_CLIENT_ID seul', () => {
    process.env.GOOGLE_CLIENT_ID = 'web.apps';
    expect(getGoogleClientIds()).toEqual(['web.apps']);
  });
});

describe('verifyGoogleCredential', () => {
  beforeEach(() => { process.env.GOOGLE_CLIENT_IDS = 'web.apps,ios.apps'; verifyIdToken.mockReset(); });
  afterEach(() => { delete process.env.GOOGLE_CLIENT_IDS; });

  it('renvoie le profil et vérifie contre tous les client IDs', async () => {
    verifyIdToken.mockResolvedValue(ticket({
      sub: '123', email: 'Awa.Diallo@Gmail.com', email_verified: true,
      given_name: 'Awa', family_name: 'Diallo',
    }));
    const p = await verifyGoogleCredential('tok');
    expect(verifyIdToken).toHaveBeenCalledWith({ idToken: 'tok', audience: ['web.apps', 'ios.apps'] });
    expect(p).toMatchObject({ sub: '123', email: 'awa.diallo@gmail.com', prenom: 'Awa', nom: 'Diallo' });
  });

  it('refuse un e-mail non vérifié', async () => {
    verifyIdToken.mockResolvedValue(ticket({ sub: '1', email: 'a@b.c', email_verified: false }));
    await expect(verifyGoogleCredential('tok')).rejects.toBeInstanceOf(GoogleAuthError);
  });

  it('refuse un jeton invalide (401)', async () => {
    verifyIdToken.mockRejectedValue(new Error('Wrong recipient'));
    await expect(verifyGoogleCredential('tok')).rejects.toMatchObject({ status: 401 });
  });

  it('répond 503 si aucun client ID n’est configuré', async () => {
    delete process.env.GOOGLE_CLIENT_IDS;
    await expect(verifyGoogleCredential('tok')).rejects.toMatchObject({ status: 503 });
    expect(verifyIdToken).not.toHaveBeenCalled();
  });
});

describe('choisirFamille', () => {
  const m = (code: string): MembershipInfo => ({
    role: 'membre', personneId: null, famille: { id: `id-${code}`, nom: `Famille ${code}`, codeUnique: code },
  });

  it('aucune famille', () => {
    expect(choisirFamille([])).toEqual({ kind: 'aucune' });
  });

  it('une seule famille → connexion directe', () => {
    expect(choisirFamille([m('ABC123')])).toMatchObject({ kind: 'ok', membership: { famille: { codeUnique: 'ABC123' } } });
  });

  it('plusieurs familles sans code → choix', () => {
    const r = choisirFamille([m('AAA111'), m('BBB222')]);
    expect(r).toEqual({ kind: 'choix', familles: [
      { nom: 'Famille AAA111', codeUnique: 'AAA111' }, { nom: 'Famille BBB222', codeUnique: 'BBB222' },
    ] });
  });

  it('code fourni (insensible à la casse)', () => {
    expect(choisirFamille([m('AAA111'), m('BBB222')], ' bbb222 ')).toMatchObject({ kind: 'ok', membership: { famille: { codeUnique: 'BBB222' } } });
  });

  it('code d’une famille dont il n’est pas membre', () => {
    expect(choisirFamille([m('AAA111')], 'ZZZ999')).toEqual({ kind: 'pas-membre' });
  });
});
