import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { generateToken, generateViewonlyToken, requireAuth, requireEdit } from '../middleware/auth';
import { AuthRequest } from '../types';
import { encryptViewonlyPassword, decryptViewonlyPassword, isEncrypted } from '../lib/viewonlySecret';
import { sendEmail, tplPasswordReset, tplEmailVerification, tplOtp } from '../lib/mailer';
import { sendSms } from '../lib/sms';
import { notifyUser, notifyFamille } from '../lib/notifications';

const router = Router();

const authLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Trop de tentatives, réessayez dans 15 minutes.' },
});

// ── Utilitaires ─────────────────────────────────────────────────────────────

function generateFamilleCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export async function generateUniqueCode(): Promise<string> {
  let code: string;
  let exists = true;
  do {
    code = generateFamilleCode();
    const found = await prisma.famille.findUnique({ where: { codeUnique: code } });
    exists = !!found;
  } while (exists);
  return code;
}

export function generateViewonlyPassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let pwd = '';
  for (let i = 0; i < 8; i++) {
    pwd += chars[Math.floor(Math.random() * chars.length)];
  }
  return pwd;
}

export async function generateUniqueUsername(base: string): Promise<string> {
  const clean = base.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
  let username = clean || 'famille';
  let i = 1;
  while (await prisma.user.findUnique({ where: { username } }) ||
         await prisma.famille.findUnique({ where: { viewonlyUsername: username } })) {
    username = `${clean}${i++}`;
  }
  return username;
}

// ── Schémas Zod ─────────────────────────────────────────────────────────────

const registerSchema = z.object({
  nomFamille: z.string().min(1, 'Nom de famille requis'),
  codeUnique: z.string().min(4).max(12).regex(/^[A-Z0-9]+$/, 'Code invalide').optional(),
  lieu: z.string().optional(),
  email: z.string().email('Email invalide').optional(),
  telephone: z.string().min(7, 'Numéro invalide').optional(),
  password: z.string().min(8, 'Minimum 8 caractères'),
  nom: z.string().min(1, 'Nom requis'),
  prenom: z.string().min(1, 'Prénom requis'),
  questionSecrete: z.string().min(1, 'Question secrète requise'),
  reponseSecrete: z.string().min(1, 'Réponse secrète requise'),
}).refine(d => d.email || d.telephone, {
  message: 'Email ou numéro de téléphone requis',
  path: ['email'],
});

const loginEmailSchema = z.object({
  familleCode: z.string().min(1),
  email: z.string().email(),
  password: z.string().min(1),
});

const loginPhoneSchema = z.object({
  familleCode: z.string().min(1),
  telephone: z.string().min(1),
  password: z.string().min(1),
});

const loginUsernameSchema = z.object({
  familleCode: z.string().min(1),
  username: z.string().min(1),
  password: z.string().min(1),
});

const loginViewonlySchema = z.object({
  familleCode: z.string().min(1),
  username: z.string().min(1),
  password: z.string().min(1),
});

// Schéma legacy (email ou tel dans le même champ) — conservé pour compatibilité
const loginLegacySchema = z.object({
  familleCode: z.string().min(1),
  identifiant: z.string().min(1),
  password: z.string().min(1),
});

const resetSchema = z.object({
  email: z.string().email(),
  questionSecrete: z.string().min(1),
  reponseSecrete: z.string().min(1),
  newPassword: z.string().min(8),
});

const createMembreSchema = z.object({
  telephone: z.string().min(1, 'Numéro de téléphone requis'),
  email: z.string().email('Email invalide').optional(),
  password: z.string().min(8, 'Minimum 8 caractères'),
  nom: z.string().min(1, 'Nom requis'),
  prenom: z.string().min(1, 'Prénom requis'),
  role: z.enum(['gestionnaire', 'membre']).default('membre'),
  personneId: z.string().uuid().optional(),
  // Le numéro a déjà un compte : l'ajouter à la famille au lieu de refuser.
  rattacher: z.boolean().default(false),
});

const completeProfileSchema = z.object({
  questionSecrete: z.string().min(1, 'Question secrète requise'),
  reponseSecrete: z.string().min(1, 'Réponse secrète requise'),
  telephone: z.string().optional(),
  email: z.string().email().optional(),
});

// ── Utilitaire normalisation téléphone ───────────────────────────────────────
function normalizePhone(phone: string): string {
  const s = phone.trim().replace(/\s/g, '');
  if (s.startsWith('00')) return '+' + s.slice(2);
  return s;
}

// ── POST /api/auth/send-otp ──────────────────────────────────────────────────
// Envoie un OTP par email ou par SMS avant inscription
const otpLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 5,
  message: { error: 'Trop de tentatives. Réessayez dans 1 heure.' } });

router.post('/send-otp', otpLimit, async (req: Request, res: Response): Promise<void> => {
  const { email, telephone } = req.body as { email?: string; telephone?: string };
  const useEmail = !!email;
  const useTel   = !useEmail && !!telephone;

  if (!useEmail && !useTel) {
    res.status(400).json({ error: 'Email ou numéro de téléphone requis' });
    return;
  }
  if (useEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email!)) {
    res.status(400).json({ error: 'Adresse email invalide' });
    return;
  }

  try {
    const code      = String(Math.floor(100000 + Math.random() * 900000));
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 min

    if (useEmail) {
      const existing = await prisma.user.findUnique({ where: { email: email! } });
      if (existing) {
        res.status(409).json({ error: 'Cet email est déjà associé à un compte' });
        return;
      }
      await prisma.otpVerification.deleteMany({ where: { email: email! } });
      await prisma.otpVerification.create({ data: { email: email!, code, expiresAt } });
      sendEmail({ to: email!, subject: 'Votre code Mam Buudu', html: tplOtp(code) });
      res.json({ message: 'Code envoyé. Vérifiez votre boîte email.' });
    } else {
      const tel = normalizePhone(telephone!);
      const existing = await prisma.user.findUnique({ where: { telephone: tel } });
      if (existing) {
        res.status(409).json({ error: 'Ce numéro est déjà associé à un compte' });
        return;
      }
      await prisma.otpVerification.deleteMany({ where: { telephone: tel } });
      await prisma.otpVerification.create({ data: { telephone: tel, code, expiresAt } });
      sendSms({ to: tel, message: `Mam Buudu - Code de vérification : ${code}. Valable 10 minutes.` });
      res.json({ message: 'Code envoyé par SMS.' });
    }
  } catch (err) {
    console.error('[send-otp]', err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /api/auth/verify-otp ────────────────────────────────────────────────
// Vérifie le code OTP et retourne un registrationToken (15 min)
router.post('/verify-otp', async (req: Request, res: Response): Promise<void> => {
  const { email, telephone, code } = req.body as { email?: string; telephone?: string; code?: string };
  const contact = email || telephone;
  if (!contact || !code) {
    res.status(400).json({ error: 'Email (ou téléphone) et code requis' });
    return;
  }

  try {
    const where = email
      ? { email,                        verifiedAt: null as null }
      : { telephone: normalizePhone(telephone!), verifiedAt: null as null };

    const otp = await prisma.otpVerification.findFirst({
      where,
      orderBy: { createdAt: 'desc' },
    });

    if (!otp) {
      res.status(400).json({ error: 'Aucun code trouvé. Renvoyez le code.' });
      return;
    }
    if (otp.expiresAt < new Date()) {
      res.status(400).json({ error: 'Code expiré. Demandez un nouveau code.' });
      return;
    }
    if (otp.code !== code.trim()) {
      res.status(400).json({ error: 'Code incorrect.' });
      return;
    }

    const registrationToken = randomBytes(32).toString('hex');
    const tokenExpiresAt    = new Date(Date.now() + 15 * 60 * 1000);

    await prisma.otpVerification.update({
      where: { id: otp.id },
      data:  { verifiedAt: new Date(), registrationToken, tokenExpiresAt },
    });

    res.json({ registrationToken });
  } catch (err) {
    console.error('[verify-otp]', err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /api/auth/register ─────────────────────────────────────────────────

/**
 * @openapi
 * /api/auth/register:
 *   post:
 *     tags: [Auth]
 *     summary: Crée un nouveau compte et une nouvelle famille
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               contact: { type: string, description: "Email ou téléphone" }
 *               nomFamille: { type: string }
 *               prenom: { type: string }
 *               nom: { type: string }
 *               password: { type: string, minLength: 8 }
 *     responses:
 *       201: { description: Compte créé, token renvoyé }
 *       400: { description: Données invalides }
 *       409: { description: Contact déjà utilisé }
 */
router.post('/register', authLimit, async (req: Request, res: Response): Promise<void> => {
  const parse = registerSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: parse.error.errors[0].message });
    return;
  }

  const { email, telephone, password, nom, prenom, questionSecrete, reponseSecrete, nomFamille, codeUnique, lieu } = parse.data;

  try {
    if (email) {
      const existingEmail = await prisma.user.findUnique({ where: { email } });
      if (existingEmail) {
        res.status(409).json({ error: 'Cet email est déjà utilisé' });
        return;
      }
    }

    if (telephone) {
      const existingTel = await prisma.user.findUnique({ where: { telephone } });
      if (existingTel) {
        res.status(409).json({ error: 'Ce numéro de téléphone est déjà utilisé' });
        return;
      }
    }

    let finalCode = codeUnique;
    if (finalCode) {
      const existingCode = await prisma.famille.findUnique({ where: { codeUnique: finalCode } });
      if (existingCode) {
        res.status(409).json({ error: 'Ce code de famille est déjà utilisé' });
        return;
      }
    } else {
      finalCode = await generateUniqueCode();
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const reponseHash = await bcrypt.hash(reponseSecrete.toLowerCase().trim(), 12);

    // Générer les accès viewonly
    const viewonlyUsername = await generateUniqueUsername(nomFamille);
    const viewonlyPassword = generateViewonlyPassword();
    const viewonlyPasswordHash = await bcrypt.hash(viewonlyPassword, 10);

    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { email, telephone, passwordHash, nom, prenom, questionSecrete, reponseHash, emailVerified: true },
      });

      const famille = await tx.famille.create({
        data: {
          nom: nomFamille, codeUnique: finalCode!, lieu,
          viewonlyUsername, viewonlyPassword: encryptViewonlyPassword(viewonlyPassword), viewonlyPasswordHash,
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
        id: result.user.id, email: result.user.email,
        telephone: result.user.telephone, nom: result.user.nom,
        prenom: result.user.prenom, role: 'admin',
        hasCompletedProfile: true, emailVerified: true,
      },
      famille: {
        id: result.famille.id, nom: result.famille.nom,
        codeUnique: result.famille.codeUnique,
        viewonlyUsername: result.famille.viewonlyUsername,
        viewonlyPassword,
      },
    });

    // Notification de bienvenue pour le fondateur
    notifyUser(result.user.id, result.famille.id, {
      type:    'bienvenue',
      titre:   `Bienvenue sur Mam Buudu, ${result.user.prenom} !`,
      message: `Votre famille "${result.famille.nom}" a été créée avec succès. Code famille : ${result.famille.codeUnique}`,
      data:    { familleId: result.famille.id, codeUnique: result.famille.codeUnique },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur lors de la création du compte' });
  }
});

// ── POST /api/auth/login ─────────────────────────────────────────────────────
// Supporte : email, telephone, username (+ viewonly via username)

/**
 * @openapi
 * /api/auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Connexion (code famille + identifiant + mot de passe)
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               familleCode: { type: string }
 *               identifiant: { type: string }
 *               password: { type: string }
 *     responses:
 *       200: { description: Connexion réussie, token renvoyé }
 *       401: { description: Identifiants invalides }
 */
router.post('/login', authLimit, async (req: Request, res: Response): Promise<void> => {
  const body = req.body as Record<string, string>;

  try {
    // Déterminer le mode de connexion
    let user: Awaited<ReturnType<typeof prisma.user.findUnique>> | null = null;
    let familleId: string | null = null;
    let role: string | null = null;
    let isViewonly = false;

    const { familleCode, password } = body;
    if (!familleCode || !password) {
      res.status(400).json({ error: 'Code famille et mot de passe requis' });
      return;
    }

    const famille = await prisma.famille.findUnique({ where: { codeUnique: familleCode.toUpperCase() } });
    if (!famille) {
      res.status(401).json({ error: 'Code de famille incorrect' });
      return;
    }

    // Tentative login viewonly
    if (body.username && famille.viewonlyUsername === body.username) {
      if (famille.viewonlyPasswordHash && await bcrypt.compare(password, famille.viewonlyPasswordHash)) {
        const token = generateViewonlyToken(famille.id, famille.viewonlyPasswordHash);
        res.json({
          token,
          isViewonly: true,
          user: { id: 'viewonly', nom: famille.nom, prenom: 'Accès', role: 'viewonly', hasCompletedProfile: true },
          famille: { id: famille.id, nom: famille.nom, codeUnique: famille.codeUnique },
        });
        return;
      }
    }

    // Login par email
    if (body.email) {
      user = await prisma.user.findUnique({ where: { email: body.email } });
    }
    // Login par téléphone
    else if (body.telephone) {
      user = await prisma.user.findUnique({ where: { telephone: body.telephone } });
    }
    // Login par username
    else if (body.username) {
      user = await prisma.user.findUnique({ where: { username: body.username } });
    }
    // Legacy: identifiant (email ou tel)
    else if (body.identifiant) {
      const isEmail = body.identifiant.includes('@');
      user = isEmail
        ? await prisma.user.findUnique({ where: { email: body.identifiant } })
        : await prisma.user.findUnique({ where: { telephone: body.identifiant } });
    }

    if (!user) {
      res.status(401).json({ error: 'Identifiant ou mot de passe incorrect' });
      return;
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      res.status(401).json({ error: 'Identifiant ou mot de passe incorrect' });
      return;
    }
    if (user.suspended) {
      res.status(403).json({ error: 'Compte suspendu' });
      return;
    }

    const membre = await prisma.familleMembre.findUnique({
      where: { familleId_userId: { familleId: famille.id, userId: user.id } },
    });
    if (!membre) {
      res.status(403).json({ error: "Vous n'êtes pas membre de cette famille" });
      return;
    }

    const token = generateToken(user.id, user.email, famille.id);
    const hasCompletedProfile = !!user.questionSecrete;

    res.json({
      token,
      user: {
        id: user.id, email: user.email, telephone: user.telephone,
        nom: user.nom, prenom: user.prenom, role: membre.role,
        hasCompletedProfile, emailVerified: user.emailVerified,
        personneId: membre.personneId,
      },
      famille: { id: famille.id, nom: famille.nom, codeUnique: famille.codeUnique },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur lors de la connexion' });
  }
});

// ── POST /api/auth/reset-password-secret ─────────────────────────────────────
// Ancienne méthode : réinitialisation par question secrète (conservée pour compat)

router.post('/reset-password-secret', authLimit, async (req: Request, res: Response): Promise<void> => {
  const parse = resetSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: parse.error.errors[0].message });
    return;
  }

  const { email, questionSecrete, reponseSecrete, newPassword } = parse.data;

  try {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      res.status(200).json({ message: 'Si ce compte existe, le mot de passe a été réinitialisé.' });
      return;
    }

    if (user.questionSecrete !== questionSecrete) {
      res.status(400).json({ error: 'Question secrète incorrecte' });
      return;
    }

    if (!user.reponseHash || !await bcrypt.compare(reponseSecrete.toLowerCase().trim(), user.reponseHash)) {
      res.status(400).json({ error: 'Réponse secrète incorrecte' });
      return;
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });

    res.json({ message: 'Mot de passe mis à jour avec succès' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur lors de la réinitialisation' });
  }
});

// ── POST /api/auth/change-password ────────────────────────────────────────────
// Changement de mot de passe pour un utilisateur déjà connecté (ancien + nouveau).
// Interdit aux sessions viewonly (pas de compte personnel, pas de mot de passe à elles).
const changePasswordSchema = z.object({
  ancienPassword:   z.string().min(1, 'Ancien mot de passe requis'),
  nouveauPassword:  z.string().min(6, 'Le nouveau mot de passe doit contenir au moins 6 caractères'),
});

router.post('/change-password', requireAuth, requireEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  const parse = changePasswordSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: parse.error.errors[0].message });
    return;
  }
  const { ancienPassword, nouveauPassword } = parse.data;

  try {
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user) {
      res.status(404).json({ error: 'Utilisateur introuvable' });
      return;
    }

    const valid = await bcrypt.compare(ancienPassword, user.passwordHash);
    if (!valid) {
      res.status(400).json({ error: 'Ancien mot de passe incorrect' });
      return;
    }

    const passwordHash = await bcrypt.hash(nouveauPassword, 12);
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });

    res.json({ message: 'Mot de passe mis à jour avec succès' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur lors du changement de mot de passe' });
  }
});

// ── Numéro déjà connu : rattacher le compte existant ─────────────────────────
// Un numéro = un seul compte, mais un compte peut appartenir à plusieurs familles.
// Sans `rattacher`, on répond 409 avec un code pour que l'application demande
// confirmation. Le mot de passe du compte existant n'est jamais modifié.
async function rattacherCompteExistant(
  req: AuthRequest,
  res: Response,
  compte: { id: string; nom: string; prenom: string },
  demande: { nom: string; prenom: string; role: 'gestionnaire' | 'membre'; personneId?: string; rattacher: boolean },
): Promise<void> {
  const familleId = req.user!.familleId;
  const cle = { familleId_userId: { familleId, userId: compte.id } };
  const actuel = await prisma.familleMembre.findUnique({ where: cle });
  const nomCompte = `${compte.prenom} ${compte.nom}`.trim();

  if (actuel?.personneId && demande.personneId && actuel.personneId !== demande.personneId) {
    res.status(409).json({
      code: 'NUMERO_AUTRE_PERSONNE',
      error: `Ce numéro est déjà celui de ${nomCompte} dans votre famille. Chaque personne doit avoir son propre numéro.`,
    });
    return;
  }

  // Le rôle de l'administrateur et son propre rôle ne se changent pas ici.
  const estMoi = compte.id === req.user!.id;
  const role = actuel && (actuel.role === 'admin' || estMoi) ? actuel.role : demande.role;

  if (!demande.rattacher) {
    res.status(409).json(actuel
      ? {
          code: 'DEJA_MEMBRE',
          error: `Ce numéro est celui de ${nomCompte}, qui a déjà un compte dans votre famille.`,
          membre: { nom: compte.nom, prenom: compte.prenom, role: actuel.role, nouveauRole: role, estMoi },
        }
      : {
          // Pas de nom ici : le compte vient peut-être d'une autre famille.
          code: 'COMPTE_EXISTANT',
          error: 'Ce numéro a déjà un compte Mam Buudu.',
        });
    return;
  }

  const lien = demande.personneId ? { personneId: demande.personneId } : {};
  if (actuel) {
    await prisma.familleMembre.update({ where: cle, data: { role, ...lien } });
  } else {
    await prisma.familleMembre.create({ data: { familleId, userId: compte.id, role, ...lien } });
  }

  res.json({
    message: `${nomCompte} est maintenant ${role}`,
    rattache: true,
    membre: { id: compte.id, nom: compte.nom, prenom: compte.prenom, role },
  });

  if (actuel) return;
  const famille = await prisma.famille.findUnique({ where: { id: familleId }, select: { nom: true } });
  notifyUser(compte.id, familleId, {
    type:    'bienvenue',
    titre:   `Bienvenue sur Mam Buudu, ${compte.prenom} !`,
    message: `Vous avez été ajouté(e) à la famille "${famille?.nom ?? ''}" en tant que ${role}.`,
    data:    { familleId, role },
  });
  notifyFamille(familleId, compte.id, {
    type:    'nouveau_membre',
    titre:   `${nomCompte} a rejoint la famille`,
    message: `${nomCompte} a été ajouté(e) en tant que ${role}.`,
    data:    { userId: compte.id, role },
  });
}

// ── POST /api/auth/membres/create ─────────────────────────────────────────────

router.post('/membres/create', requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  if (req.user?.isViewonly) {
    res.status(403).json({ error: 'Accès refusé' });
    return;
  }

  const demandeur = await prisma.familleMembre.findUnique({
    where: { familleId_userId: { familleId: req.user!.familleId, userId: req.user!.id } },
  });
  if (!demandeur || (demandeur.role !== 'admin' && demandeur.role !== 'gestionnaire')) {
    res.status(403).json({ error: 'Seuls les administrateurs et gestionnaires peuvent créer des membres' });
    return;
  }

  const parse = createMembreSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: parse.error.errors[0].message });
    return;
  }

  const { telephone, email, password, nom, prenom, role, personneId, rattacher } = parse.data;

  try {
    if (personneId) {
      const personne = await prisma.personne.findFirst({
        where: { id: personneId, familleId: req.user!.familleId },
        include: { familleMembre: true },
      });
      if (!personne) {
        res.status(404).json({ error: 'Personne introuvable dans cette famille' });
        return;
      }
      if (personne.familleMembre) {
        res.status(409).json({ error: 'Cette personne a déjà un compte' });
        return;
      }
    }

    const existingTel = await prisma.user.findUnique({ where: { telephone } });
    if (existingTel) {
      await rattacherCompteExistant(req, res, existingTel, { nom, prenom, role, personneId, rattacher });
      return;
    }

    if (email) {
      const existingEmail = await prisma.user.findUnique({ where: { email } });
      if (existingEmail) {
        res.status(409).json({ error: 'Cet email est déjà utilisé' });
        return;
      }
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { telephone, email: email || null, passwordHash, nom, prenom },
      });
      await tx.familleMembre.create({
        data: { userId: user.id, familleId: req.user!.familleId, role, ...(personneId ? { personneId } : {}) },
      });
      return user;
    });

    const famille = await prisma.famille.findUnique({
      where: { id: req.user!.familleId },
      select: { nom: true },
    });

    res.status(201).json({
      message: `${prenom} ${nom} a été ajouté(e) comme ${role}`,
      membre: { id: result.id, email: result.email, telephone: result.telephone, nom: result.nom, prenom: result.prenom, role },
    });

    // Notifier le nouveau membre + toute la famille
    notifyUser(result.id, req.user!.familleId, {
      type:    'bienvenue',
      titre:   `Bienvenue sur Mam Buudu, ${prenom} !`,
      message: `Vous avez été ajouté(e) à la famille "${famille?.nom ?? ''}" en tant que ${role}.`,
      data:    { familleId: req.user!.familleId, role },
    });
    notifyFamille(req.user!.familleId, result.id, {
      type:    'nouveau_membre',
      titre:   `${prenom} ${nom} a rejoint la famille`,
      message: `${prenom} ${nom} a été ajouté(e) en tant que ${role}.`,
      data:    { userId: result.id, role },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur lors de la création du membre' });
  }
});

// ── POST /api/auth/complete-profile ──────────────────────────────────────────
// Le nouveau membre complète sa question secrète et réponse à la première connexion

router.post('/complete-profile', requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  if (req.user?.isViewonly) {
    res.status(403).json({ error: 'Accès refusé' });
    return;
  }

  const parse = completeProfileSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: parse.error.errors[0].message });
    return;
  }

  const { questionSecrete, reponseSecrete, telephone, email } = parse.data;

  try {
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user) {
      res.status(404).json({ error: 'Utilisateur introuvable' });
      return;
    }

    if (user.questionSecrete) {
      res.status(400).json({ error: 'Profil déjà complété' });
      return;
    }

    const updates: Record<string, string | null> = {
      questionSecrete,
      reponseHash: await bcrypt.hash(reponseSecrete.toLowerCase().trim(), 12),
    };

    if (telephone && !user.telephone) {
      const existingTel = await prisma.user.findUnique({ where: { telephone } });
      if (existingTel) {
        res.status(409).json({ error: 'Ce numéro est déjà utilisé' });
        return;
      }
      updates.telephone = telephone;
    }

    if (email && !user.email) {
      const existingEmail = await prisma.user.findUnique({ where: { email } });
      if (existingEmail) {
        res.status(409).json({ error: 'Cet email est déjà utilisé' });
        return;
      }
      updates.email = email;
    }

    await prisma.user.update({ where: { id: req.user!.id }, data: updates });

    res.json({ message: 'Profil complété avec succès' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur lors de la mise à jour du profil' });
  }
});

// ── GET /api/auth/viewonly-credentials ───────────────────────────────────────
// Retourne les accès viewonly de la famille (admin uniquement)

async function requireAdminOuGestionnaire(req: AuthRequest, res: Response): Promise<boolean> {
  if (req.user?.isViewonly) {
    res.status(403).json({ error: 'Accès refusé' });
    return false;
  }
  const demandeur = await prisma.familleMembre.findUnique({
    where: { familleId_userId: { familleId: req.user!.familleId, userId: req.user!.id } },
  });
  if (!demandeur || (demandeur.role !== 'admin' && demandeur.role !== 'gestionnaire')) {
    res.status(403).json({ error: 'Seuls les administrateurs et gestionnaires peuvent accéder aux accès lecture seule' });
    return false;
  }
  return true;
}

router.get('/viewonly-credentials', requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  if (!(await requireAdminOuGestionnaire(req, res))) return;

  try {
    let famille = await prisma.famille.findUnique({
      where: { id: req.user!.familleId },
      select: { nom: true, viewonlyUsername: true, viewonlyPassword: true, viewonlyPasswordHash: true, codeUnique: true },
    });

    if (!famille) {
      res.status(404).json({ error: 'Famille introuvable' });
      return;
    }

    // Génération à la volée pour les familles existantes sans credentials viewonly
    // (ou dont le mot de passe n'est plus lisible, ex. clé de chiffrement changée)
    let viewonlyPassword = decryptViewonlyPassword(famille.viewonlyPassword);
    if (!famille.viewonlyUsername || !viewonlyPassword) {
      const viewonlyUsername = famille.viewonlyUsername ?? await generateUniqueUsername(famille.nom);
      viewonlyPassword = generateViewonlyPassword();
      const viewonlyPasswordHash = await bcrypt.hash(viewonlyPassword, 10);

      await prisma.famille.update({
        where: { id: req.user!.familleId },
        data: { viewonlyUsername, viewonlyPassword: encryptViewonlyPassword(viewonlyPassword), viewonlyPasswordHash },
      });

      famille = { ...famille, viewonlyUsername, viewonlyPasswordHash };
    } else if (!isEncrypted(famille.viewonlyPassword)) {
      // Migration douce : valeur héritée en clair → chiffrée, sans changer le mot de passe
      await prisma.famille.update({
        where: { id: req.user!.familleId },
        data: { viewonlyPassword: encryptViewonlyPassword(viewonlyPassword) },
      });
    }

    res.json({
      viewonlyUsername: famille.viewonlyUsername,
      viewonlyPassword,
      familleCode: famille.codeUnique,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur' });
  }
});

// ── POST /api/auth/viewonly-credentials/regenerate ────────────────────────────
// Régénère le mot de passe lecture seule (invalide l'ancien immédiatement).
router.post('/viewonly-credentials/regenerate', requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  if (!(await requireAdminOuGestionnaire(req, res))) return;

  try {
    const famille = await prisma.famille.findUnique({ where: { id: req.user!.familleId }, select: { viewonlyUsername: true } });
    if (!famille) {
      res.status(404).json({ error: 'Famille introuvable' });
      return;
    }

    const viewonlyPassword = generateViewonlyPassword();
    const viewonlyPasswordHash = await bcrypt.hash(viewonlyPassword, 10);

    const updated = await prisma.famille.update({
      where: { id: req.user!.familleId },
      data: { viewonlyPassword: encryptViewonlyPassword(viewonlyPassword), viewonlyPasswordHash },
      select: { viewonlyUsername: true, codeUnique: true },
    });

    res.json({
      viewonlyUsername: updated.viewonlyUsername,
      viewonlyPassword,
      familleCode: updated.codeUnique,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur' });
  }
});

// ── GET /api/auth/me ──────────────────────────────────────────────────────────

router.get('/me', requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  if (req.user?.isViewonly) {
    res.json({ isViewonly: true });
    return;
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { id: true, email: true, telephone: true, nom: true, prenom: true, createdAt: true },
    });

    const familles = await prisma.familleMembre.findMany({
      where: { userId: req.user!.id },
      include: { famille: { select: { id: true, nom: true, codeUnique: true, lieu: true } } },
    });

    res.json({
      user,
      familles: familles.map(m => ({ ...m.famille, role: m.role })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur' });
  }
});

// ── POST /api/auth/forgot-password ───────────────────────────────────────────
// Envoie un email de réinitialisation (rate-limited)

const forgotLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: { error: 'Trop de demandes, réessayez dans 1 heure.' },
});

router.post('/forgot-password', forgotLimit, async (req: Request, res: Response): Promise<void> => {
  const { email } = req.body;
  if (!email || typeof email !== 'string') {
    res.status(400).json({ error: 'Email requis' });
    return;
  }

  // Toujours répondre 200 pour ne pas révéler si l'email existe
  res.json({ message: 'Si cet email est enregistré, vous recevrez un lien de réinitialisation.' });

  try {
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase().trim() } });
    if (!user) return;

    const token     = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1h

    await prisma.passwordReset.create({
      data: { userId: user.id, token, expiresAt },
    });

    const frontendUrl = process.env.FRONTEND_URL ?? 'https://mam-buudu.vercel.app';
    const lien        = `${frontendUrl}/auth/reset-password?token=${token}`;

    await sendEmail({
      to:      user.email!,
      subject: 'Réinitialisation de votre mot de passe Mam Buudu',
      html:    tplPasswordReset(`${user.prenom} ${user.nom}`, lien),
    });
  } catch (err) {
    console.error('[forgot-password]', err);
  }
});

// ── POST /api/auth/reset-password ─────────────────────────────────────────────
// Valide le token et met à jour le mot de passe

router.post('/reset-password', async (req: Request, res: Response): Promise<void> => {
  const { token, password } = req.body;
  if (!token || !password || password.length < 8) {
    res.status(400).json({ error: 'Token et mot de passe (8 car. min.) requis' });
    return;
  }

  try {
    const reset = await prisma.passwordReset.findUnique({
      where: { token },
      include: { user: true },
    });

    if (!reset || reset.usedAt || reset.expiresAt < new Date()) {
      res.status(400).json({ error: 'Lien invalide ou expiré.' });
      return;
    }

    const passwordHash = await bcrypt.hash(password, 12);

    await prisma.$transaction([
      prisma.user.update({ where: { id: reset.userId }, data: { passwordHash } }),
      prisma.passwordReset.update({ where: { id: reset.id }, data: { usedAt: new Date() } }),
    ]);

    res.json({ message: 'Mot de passe réinitialisé avec succès.' });
  } catch (err) {
    console.error('[reset-password]', err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /api/auth/send-verification-email ────────────────────────────────────
// Envoie (ou renvoie) l'email de vérification

router.post('/send-verification-email', requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  if (req.user?.isViewonly) { res.status(403).json({ error: 'Accès refusé' }); return; }

  try {
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user) { res.status(404).json({ error: 'Utilisateur introuvable' }); return; }
    if (!user.email) { res.status(400).json({ error: 'Aucun email associé à ce compte' }); return; }
    if (user.emailVerified) { res.json({ message: 'Email déjà vérifié' }); return; }

    const token     = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h

    await prisma.emailVerification.create({
      data: { userId: user.id, token, expiresAt },
    });

    const frontendUrl = process.env.FRONTEND_URL ?? 'https://mam-buudu.vercel.app';
    const lien        = `${frontendUrl}/auth/verify-email?token=${token}`;

    await sendEmail({
      to:      user.email,
      subject: 'Vérification de votre adresse email — Mam Buudu',
      html:    tplEmailVerification(`${user.prenom} ${user.nom}`, lien),
    });

    res.json({ message: 'Email de vérification envoyé.' });
  } catch (err) {
    console.error('[send-verification]', err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /api/auth/verify-email ───────────────────────────────────────────────
// Valide le token de vérification email

router.post('/verify-email', async (req: Request, res: Response): Promise<void> => {
  const { token } = req.body;
  if (!token) { res.status(400).json({ error: 'Token requis' }); return; }

  try {
    const record = await prisma.emailVerification.findUnique({ where: { token } });

    if (!record || record.usedAt || record.expiresAt < new Date()) {
      res.status(400).json({ error: 'Lien invalide ou expiré.' });
      return;
    }

    await prisma.$transaction([
      prisma.user.update({ where: { id: record.userId }, data: { emailVerified: true } }),
      prisma.emailVerification.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
    ]);

    res.json({ message: 'Email vérifié avec succès.' });
  } catch (err) {
    console.error('[verify-email]', err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

export default router;
