import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { generateToken } from '../middleware/auth';
import { notifyUser } from '../lib/notifications';
import {
  verifyGoogleCredential, choisirFamille, GoogleAuthError, GoogleProfile,
} from '../lib/googleAuth';
import { generateUniqueCode, generateUniqueUsername, generateViewonlyPassword } from './auth';

/**
 * Connexion / inscription avec Google.
 * Monté sur /api/auth (voir app.ts) :
 *   POST /api/auth/google           → connexion d'un compte existant (lié par e-mail)
 *   POST /api/auth/google/register  → création d'un espace familial avec un compte Google
 *   GET  /api/auth/google/config    → indique au client si Google est activé
 */
const router = Router();

const googleLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: 'Trop de tentatives, réessayez dans 15 minutes.' },
});

const loginSchema = z.object({
  credential: z.string().min(20, 'Jeton Google manquant'),
  familleCode: z.string().trim().min(1).optional(),
});

const registerSchema = z.object({
  credential: z.string().min(20, 'Jeton Google manquant'),
  nomFamille: z.string().trim().min(1, 'Nom de famille requis'),
  codeUnique: z.string().min(4).max(12).regex(/^[A-Z0-9]+$/, 'Code invalide').optional(),
  lieu: z.string().optional(),
  prenom: z.string().trim().min(1).optional(),
  nom: z.string().trim().min(1).optional(),
});

async function verifier(credential: string, res: Response): Promise<GoogleProfile | null> {
  try {
    return await verifyGoogleCredential(credential);
  } catch (err) {
    if (err instanceof GoogleAuthError) {
      res.status(err.status).json({ error: err.message });
      return null;
    }
    throw err;
  }
}

function findUserByEmail(email: string) {
  // Les e-mails existants ont pu être saisis avec des majuscules.
  return prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
}

// ── GET /api/auth/google/config ─────────────────────────────────────────────
router.get('/google/config', (_req: Request, res: Response) => {
  const ids = (process.env.GOOGLE_CLIENT_IDS ?? process.env.GOOGLE_CLIENT_ID ?? '').trim();
  res.json({ enabled: ids.length > 0 });
});

// ── POST /api/auth/google ───────────────────────────────────────────────────
/**
 * @openapi
 * /api/auth/google:
 *   post:
 *     tags: [Auth]
 *     summary: Connexion avec Google (ID token Google Identity Services)
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               credential: { type: string, description: "ID token renvoyé par Google" }
 *               familleCode: { type: string, description: "Optionnel si l'utilisateur n'a qu'une famille" }
 *     responses:
 *       200: { description: "Connexion réussie (token), ou needsFamilleChoice + liste des familles" }
 *       401: { description: Jeton Google invalide }
 *       403: { description: Compte suspendu ou pas membre de la famille }
 *       404: { description: "Aucun compte avec cet e-mail (code GOOGLE_NO_ACCOUNT)" }
 */
router.post('/google', googleLimit, async (req: Request, res: Response): Promise<void> => {
  const parse = loginSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: parse.error.errors[0].message });
    return;
  }

  try {
    const profile = await verifier(parse.data.credential, res);
    if (!profile) return;

    const user = await findUserByEmail(profile.email);
    if (!user) {
      res.status(404).json({
        error: "Aucun compte Mam Buudu n'est associé à cet e-mail Google.",
        code: 'GOOGLE_NO_ACCOUNT',
        google: { email: profile.email, prenom: profile.prenom, nom: profile.nom },
      });
      return;
    }
    if (user.suspended) {
      res.status(403).json({ error: 'Compte suspendu' });
      return;
    }

    const memberships = await prisma.familleMembre.findMany({
      where: { userId: user.id },
      include: { famille: { select: { id: true, nom: true, codeUnique: true } } },
      orderBy: { joinedAt: 'asc' },
    });

    const choix = choisirFamille(memberships, parse.data.familleCode);
    if (choix.kind === 'aucune') {
      res.status(403).json({ error: "Votre compte n'est rattaché à aucune famille." });
      return;
    }
    if (choix.kind === 'pas-membre') {
      res.status(403).json({ error: "Vous n'êtes pas membre de cette famille" });
      return;
    }
    if (choix.kind === 'choix') {
      res.json({ needsFamilleChoice: true, familles: choix.familles });
      return;
    }

    const { famille, role, personneId } = choix.membership;

    // Google a vérifié l'adresse : on peut la marquer vérifiée chez nous.
    if (!user.emailVerified) {
      await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
    }

    const token = generateToken(user.id, user.email, famille.id);
    res.json({
      token,
      user: {
        id: user.id, email: user.email, telephone: user.telephone,
        nom: user.nom, prenom: user.prenom, role,
        // La question secrète sert à récupérer un mot de passe ; avec Google
        // l'utilisateur récupère son accès via Google, on ne la force pas.
        hasCompletedProfile: true,
        emailVerified: true,
        personneId,
      },
      famille: { id: famille.id, nom: famille.nom, codeUnique: famille.codeUnique },
    });
  } catch (err) {
    console.error('[auth/google]', err);
    res.status(500).json({ error: 'Erreur lors de la connexion avec Google' });
  }
});

// ── POST /api/auth/google/register ──────────────────────────────────────────
/**
 * @openapi
 * /api/auth/google/register:
 *   post:
 *     tags: [Auth]
 *     summary: Crée un compte et un espace familial à partir d'un compte Google
 *     security: []
 *     responses:
 *       201: { description: Compte et famille créés, token renvoyé }
 *       409: { description: E-mail ou code famille déjà utilisé }
 */
router.post('/google/register', googleLimit, async (req: Request, res: Response): Promise<void> => {
  const parse = registerSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: parse.error.errors[0].message });
    return;
  }
  const { credential, nomFamille, codeUnique, lieu } = parse.data;

  try {
    const profile = await verifier(credential, res);
    if (!profile) return;

    if (await findUserByEmail(profile.email)) {
      res.status(409).json({
        error: 'Un compte existe déjà avec cet e-mail. Connectez-vous avec Google.',
        code: 'GOOGLE_ACCOUNT_EXISTS',
      });
      return;
    }

    let finalCode = codeUnique;
    if (finalCode) {
      if (await prisma.famille.findUnique({ where: { codeUnique: finalCode } })) {
        res.status(409).json({ error: 'Ce code de famille est déjà utilisé' });
        return;
      }
    } else {
      finalCode = await generateUniqueCode();
    }

    // Mot de passe aléatoire inutilisable : l'utilisateur pourra en définir un
    // plus tard via « Mot de passe oublié » s'il veut aussi se connecter sans Google.
    const passwordHash = await bcrypt.hash(randomBytes(32).toString('hex'), 12);
    const viewonlyUsername = await generateUniqueUsername(nomFamille);
    const viewonlyPassword = generateViewonlyPassword();
    const viewonlyPasswordHash = await bcrypt.hash(viewonlyPassword, 10);

    const prenom = parse.data.prenom ?? profile.prenom;
    const nom = parse.data.nom ?? (profile.nom || nomFamille);

    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { email: profile.email, passwordHash, nom, prenom, emailVerified: true },
      });
      const famille = await tx.famille.create({
        data: {
          nom: nomFamille, codeUnique: finalCode!, lieu,
          viewonlyUsername, viewonlyPassword, viewonlyPasswordHash,
        },
      });
      await tx.familleMembre.create({
        data: { userId: user.id, familleId: famille.id, role: 'admin' },
      });
      return { user, famille };
    });

    const token = generateToken(result.user.id, result.user.email, result.famille.id);
    res.status(201).json({
      token,
      user: {
        id: result.user.id, email: result.user.email, telephone: null,
        nom: result.user.nom, prenom: result.user.prenom, role: 'admin',
        hasCompletedProfile: true, emailVerified: true,
      },
      famille: {
        id: result.famille.id, nom: result.famille.nom,
        codeUnique: result.famille.codeUnique,
        viewonlyUsername: result.famille.viewonlyUsername,
        viewonlyPassword: result.famille.viewonlyPassword,
      },
    });

    notifyUser(result.user.id, result.famille.id, {
      type: 'bienvenue',
      titre: `Bienvenue sur Mam Buudu, ${result.user.prenom} !`,
      message: `Votre famille "${result.famille.nom}" a été créée avec succès. Code famille : ${result.famille.codeUnique}`,
      data: { familleId: result.famille.id, codeUnique: result.famille.codeUnique },
    });
  } catch (err) {
    console.error('[auth/google/register]', err);
    res.status(500).json({ error: 'Erreur lors de la création du compte' });
  }
});

export default router;
