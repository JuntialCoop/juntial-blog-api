import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { User } from '../models/index.js';
import { HttpError, safeEqual } from '../utils/helpers.js';

// Lector logueado con Google (sesión persistente en cookie)
export async function loadUser(req, _res, next) {
  try {
    if (req.session?.userId) {
      const user = await User.findById(req.session.userId).lean();
      if (user && !user.banned) req.user = user;
      else req.session.userId = undefined;
    }
    next();
  } catch (e) { next(e); }
}

export function requireUser(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Inicia sesión con Google para continuar'));
  next();
}

// Administrador: Bearer JWT (de /api/admin/login) o cabecera x-api-key
export function requireAdmin(req, _res, next) {
  const key = req.get('x-api-key');
  if (key && config.adminApiKey && safeEqual(key, config.adminApiKey)) return next();
  const h = req.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return next(new HttpError(401, 'Falta token de administrador'));
  try {
    const p = jwt.verify(token, config.jwtSecret);
    if (p.role !== 'admin') throw new Error();
    req.admin = p;
    next();
  } catch { next(new HttpError(401, 'Token de administrador inválido o caducado')); }
}

export const signAdminToken = () => jwt.sign({ role: 'admin' }, config.jwtSecret, { expiresIn: config.adminTokenTtl });
