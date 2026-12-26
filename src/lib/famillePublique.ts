/**
 * Retire d'une famille le mot de passe lecture seule et son empreinte avant de
 * l'envoyer au client. L'admin les consulte uniquement via
 * GET /api/auth/viewonly-credentials.
 */
export function sansSecretsLectureSeule<T extends object>(
  famille: T,
): Omit<T, 'viewonlyPassword' | 'viewonlyPasswordHash'> {
  const { viewonlyPassword: _mdp, viewonlyPasswordHash: _hash, ...reste } = famille as T & {
    viewonlyPassword?: unknown;
    viewonlyPasswordHash?: unknown;
  };
  return reste;
}
