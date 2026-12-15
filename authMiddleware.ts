import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getAdminEmails } from './store.ts';

interface FirebaseAppletConfig {
  projectId: string;
}

let cachedProjectId: string | null = null;

function getFirebaseProjectId(): string {
  if (cachedProjectId) return cachedProjectId;
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as FirebaseAppletConfig;
  if (!parsed.projectId || parsed.projectId === 'remixed-project-id') {
    throw new Error('Firebase no está aprovisionado correctamente.');
  }
  cachedProjectId = parsed.projectId;
  return parsed.projectId;
}

function getAdminAuth() {
  const projectId = getFirebaseProjectId();
  const app = getApps().length ? getApp() : initializeApp({ projectId });
  return getAuth(app);
}

export interface AuthenticatedRequest extends Request {
  authUser?: DecodedIdToken;
}

export function isVerifiedAdmin(user: DecodedIdToken | undefined): boolean {
  if (!user || !user.email || user.email_verified !== true) {
    return false;
  }
  const email = user.email.toLowerCase();
  const primary = (process.env.ADMIN_EMAIL || 'javierapeoboste@gmail.com').toLowerCase();
  if (email === primary) return true;
  return getAdminEmails().includes(email);
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Debes iniciar sesión con tu cuenta de Google para continuar.' });
      return;
    }
    const idToken = authHeader.slice(7).trim();
    if (!idToken) {
      res.status(401).json({ error: 'Token de autenticación vacío.' });
      return;
    }
    const decoded = await getAdminAuth().verifyIdToken(idToken);
    req.authUser = decoded;
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Sesión expirada o inválida';
    res.status(401).json({ error: `Autenticación inválida: ${message}` });
  }
}

export async function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  await requireAuth(req, res, () => {
    if (!isVerifiedAdmin(req.authUser)) {
      res.status(403).json({
        error: 'Acceso denegado: se requieren permisos exclusivos de administrador.',
      });
      return;
    }
    next();
  });
}
