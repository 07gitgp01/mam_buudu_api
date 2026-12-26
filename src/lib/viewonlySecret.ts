import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

/**
 * Mot de passe du lien lecture seule.
 *
 * L'admin doit pouvoir le revoir pour le partager (WhatsApp, SMS) : on ne peut
 * donc pas seulement le hacher. Il est stocké CHIFFRÉ (AES-256-GCM) dans
 * `famille.viewonlyPassword`, la vérification à la connexion se faisant
 * toujours sur `viewonlyPasswordHash` (bcrypt). Une fuite de la base ne donne
 * plus les mots de passe sans la clé.
 *
 * Clé : VIEWONLY_ENC_KEY (conseillé), sinon dérivée de JWT_SECRET.
 */
const PREFIX = 'enc:v1:';

function key(): Buffer {
  const secret = process.env.VIEWONLY_ENC_KEY || process.env.JWT_SECRET;
  if (!secret) throw new Error('VIEWONLY_ENC_KEY ou JWT_SECRET requis');
  return createHash('sha256').update(`viewonly:${secret}`).digest();
}

export function encryptViewonlyPassword(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function isEncrypted(stored: string | null | undefined): boolean {
  return !!stored && stored.startsWith(PREFIX);
}

/** Déchiffre ; une valeur héritée en clair est renvoyée telle quelle. */
export function decryptViewonlyPassword(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (!isEncrypted(stored)) return stored;
  try {
    const raw = Buffer.from(stored.slice(PREFIX.length), 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null; // clé changée : l'admin devra régénérer
  }
}

/**
 * Empreinte courte du hash du mot de passe lecture seule, mise dans le token.
 * Régénérer le mot de passe change le hash, donc invalide tous les tokens
 * lecture seule déjà émis.
 */
export function viewonlyFingerprint(passwordHash: string | null | undefined): string {
  return createHash('sha256').update(passwordHash ?? '').digest('base64url').slice(0, 16);
}
