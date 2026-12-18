import { Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../types';
import { viewonlyFingerprint } from '../lib/viewonlySecret';

interface JwtPayload {
  userId: string;
  email: string | null;
  familleId: string;
  isViewonly?: boolean;
  pv?: string; // empreinte du mot de passe lecture seule (révocation)
}

export async function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const header = req.headers.authorization;

  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Token manquant ou invalide' });
    return;
  }

  const token = header.substring(7);

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET!) as JwtPayload;

    if (decoded.isViewonly) {
      // Token viewonly : vérifier que la famille existe encore
      const famille = await prisma.famille.findUnique({ where: { id: decoded.familleId } });
      if (!famille) {
        res.status(401).json({ error: 'Famille introuvable' });
        return;
      }
      // Mot de passe régénéré depuis l'émission du token → accès révoqué.
      if (decoded.pv !== viewonlyFingerprint(famille.viewonlyPasswordHash)) {
        res.status(401).json({ error: 'Accès lecture seule expiré. Reconnectez-vous avec le nouveau mot de passe.' });
        return;
      }
      req.user = { id: 'viewonly', email: null, familleId: decoded.familleId, isViewonly: true };
      next();
      return;
    }

    // Token normal : vérifier que l'utilisateur existe et appartient à la famille
    const user = await prisma.user.findUnique({ where: { id: decoded.userId } });
    if (!user) {
      res.status(401).json({ error: 'Utilisateur introuvable' });
      return;
    }
    if (user.suspended) {
      res.status(403).json({ error: 'Compte suspendu' });
      return;
    }

    const membre = await prisma.familleMembre.findUnique({
      where: { familleId_userId: { familleId: decoded.familleId, userId: decoded.userId } },
    });
    if (!membre) {
      res.status(403).json({ error: 'Accès à cette famille refusé' });
      return;
    }

    req.user = { id: decoded.userId, email: decoded.email, familleId: decoded.familleId, role: membre.role };
    next();
  } catch {
    res.status(401).json({ error: 'Token expiré ou invalide' });
  }
}

// Bloque uniquement les liens de partage "lecture seule" (isViewonly).
// Utilisé pour les contenus que tout membre de la famille peut créer (ex. stories).
export function requireEdit(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): void {
  if (req.user?.isViewonly) {
    res.status(403).json({ error: 'Accès en lecture seule. Connectez-vous avec un compte personnel pour modifier les données.' });
    return;
  }
  next();
}

// Bloque les liens "lecture seule" ET les comptes membre simples (rôle 'membre').
// Utilisé pour les données de gestion de l'arbre (personnes, unions, timeline, photos)
// réservées aux rôles admin/gestionnaire.
export function requireManage(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): void {
  if (req.user?.isViewonly || req.user?.role === 'membre') {
    res.status(403).json({ error: 'Action réservée aux administrateurs et gestionnaires de la famille.' });
    return;
  }
  next();
}

export function generateToken(userId: string, email: string | null, familleId: string): string {
  const expiresIn = (process.env.JWT_EXPIRES_IN || '30d') as unknown as number;
  return jwt.sign({ userId, email, familleId }, process.env.JWT_SECRET!, { expiresIn });
}

export function generateViewonlyToken(familleId: string, viewonlyPasswordHash: string | null): string {
  // 365 jours ; révoqué dès que le mot de passe lecture seule est régénéré.
  return jwt.sign(
    { userId: 'viewonly', email: null, familleId, isViewonly: true, pv: viewonlyFingerprint(viewonlyPasswordHash) },
    process.env.JWT_SECRET!,
    { expiresIn: 365 * 24 * 3600 }
  );
}
