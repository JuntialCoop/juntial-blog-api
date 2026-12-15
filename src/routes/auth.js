// Login de lectores con Google. El front usa Google Identity Services ("Sign in with Google"),
// recibe un ID token (credential) y lo manda aquí. La sesión queda activa hasta que el usuario sale.
import { Router } from 'express';
import { OAuth2Client } from 'google-auth-library';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { User } from '../models/index.js';
import { asyncH, HttpError } from '../utils/helpers.js';

const router = Router();
const google = new OAuth2Client(config.googleClientId);
const limiter = rateLimit({ windowMs: 15 * 60e3, limit: 50 });

const publicUser = (u) => u && ({ id: u._id, name: u.name, email: u.email, avatar: u.avatar });

router.post('/google', limiter, asyncH(async (req, res) => {
  const { credential } = req.body || {};
  if (!credential) throw new HttpError(400, 'Falta credential');
  let payload;
  try {
    const ticket = await google.verifyIdToken({ idToken: credential, audience: config.googleClientId });
    payload = ticket.getPayload();
  } catch { throw new HttpError(401, 'Token de Google inválido'); }
  if (!payload?.sub || payload.email_verified === false) throw new HttpError(401, 'Cuenta de Google no verificada');

  const user = await User.findOneAndUpdate(
    { googleId: payload.sub },
    { $set: { email: payload.email, name: payload.name, avatar: payload.picture, lastLoginAt: new Date() } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  if (user.banned) throw new HttpError(403, 'Tu cuenta no puede comentar');

  await new Promise((ok, ko) => req.session.regenerate((e) => (e ? ko(e) : ok())));
  req.session.userId = String(user._id);
  res.json({ user: publicUser(user) });
}));

router.get('/me', (req, res) => res.json({ user: publicUser(req.user) || null }));

router.post('/logout', (req, res, next) => {
  req.session.destroy((e) => {
    if (e) return next(e);
    res.clearCookie('jblog.sid', { domain: config.cookieDomain, path: '/' });
    res.json({ ok: true });
  });
});

export default router;
