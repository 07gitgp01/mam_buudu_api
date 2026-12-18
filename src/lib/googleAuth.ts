import { OAuth2Client } from 'google-auth-library';

/**
 * Connexion avec Google (Google Identity Services).
 *
 * Le client (web Angular ou app Flutter) obtient un « ID token » signé par Google
 * et l'envoie à l'API. L'API vérifie la signature, l'émetteur, l'expiration et
 * l'audience (= un de nos Client IDs OAuth), puis lie le compte Google à un
 * utilisateur existant par son adresse e-mail. Aucun mot de passe Google ne
 * transite par nos serveurs et on ne garde aucun jeton Google.
 */

export interface GoogleProfile {
  sub: string;
  email: string;
  prenom: string;
  nom: string;
  picture?: string;
}

export class GoogleAuthError extends Error {
  constructor(message: string, public status = 401) {
    super(message);
  }
}

/**
 * Client IDs autorisés (audience du jeton), séparés par des virgules :
 * client « Web » (utilisé aussi comme serverClientId sur Android), client iOS…
 */
export function getGoogleClientIds(): string[] {
  return (process.env.GOOGLE_CLIENT_IDS ?? process.env.GOOGLE_CLIENT_ID ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

let client: OAuth2Client | null = null;
function getClient(): OAuth2Client {
  if (!client) client = new OAuth2Client();
  return client;
}

export async function verifyGoogleCredential(credential: string): Promise<GoogleProfile> {
  const audience = getGoogleClientIds();
  if (audience.length === 0) {
    throw new GoogleAuthError("La connexion Google n'est pas configurée sur le serveur", 503);
  }

  let payload;
  try {
    const ticket = await getClient().verifyIdToken({ idToken: credential, audience });
    payload = ticket.getPayload();
  } catch {
    throw new GoogleAuthError('Jeton Google invalide ou expiré');
  }

  if (!payload?.email || !payload.sub) {
    throw new GoogleAuthError('Le compte Google ne fournit pas d’adresse e-mail');
  }
  if (payload.email_verified !== true) {
    throw new GoogleAuthError("L'adresse e-mail de ce compte Google n'est pas vérifiée");
  }

  const email = payload.email.toLowerCase();
  return {
    sub: payload.sub,
    email,
    prenom: payload.given_name?.trim() || payload.name?.trim() || email.split('@')[0],
    nom: payload.family_name?.trim() || '',
    picture: payload.picture,
  };
}

export interface MembershipInfo {
  role: string;
  personneId: string | null;
  famille: { id: string; nom: string; codeUnique: string | null };
}

export type FamilleChoice =
  | { kind: 'ok'; membership: MembershipInfo }
  | { kind: 'aucune' }
  | { kind: 'pas-membre' }
  | { kind: 'choix'; familles: { nom: string; codeUnique: string | null }[] };

/**
 * Choisit la famille dans laquelle ouvrir la session :
 * - code famille fourni → cette famille (si l'utilisateur en est membre) ;
 * - sinon, une seule famille → celle-ci ;
 * - plusieurs familles → le client doit demander laquelle.
 */
export function choisirFamille(memberships: MembershipInfo[], familleCode?: string): FamilleChoice {
  if (memberships.length === 0) return { kind: 'aucune' };

  if (familleCode) {
    const code = familleCode.trim().toUpperCase();
    const m = memberships.find((x) => (x.famille.codeUnique ?? '').toUpperCase() === code);
    return m ? { kind: 'ok', membership: m } : { kind: 'pas-membre' };
  }

  if (memberships.length === 1) return { kind: 'ok', membership: memberships[0] };

  return {
    kind: 'choix',
    familles: memberships.map((m) => ({ nom: m.famille.nom, codeUnique: m.famille.codeUnique })),
  };
}
