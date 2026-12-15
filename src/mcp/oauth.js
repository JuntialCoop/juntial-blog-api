// Servidor OAuth 2.1 mínimo para conectar Claude al MCP.
// Flujo: Claude descubre los metadatos → se registra (DCR) → abre /oauth/authorize →
// el admin escribe la clave MCP_ACCESS_KEY del .env → código + PKCE → /oauth/token → Bearer.
import { Router } from 'express';
import express from 'express';
import crypto from 'node:crypto';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { OAuthClient, OAuthCode, OAuthToken } from '../models/index.js';
import { sha256, randomToken, safeEqual, asyncH } from '../utils/helpers.js';

export const router = Router();
const form = express.urlencoded({ extended: false });
const json = express.json();

const issuer = () => config.baseUrl;
const resourceUrl = () => `${config.baseUrl}/mcp`;

const asMeta = () => ({
  issuer: issuer(),
  authorization_endpoint: `${issuer()}/oauth/authorize`,
  token_endpoint: `${issuer()}/oauth/token`,
  registration_endpoint: `${issuer()}/oauth/register`,
  revocation_endpoint: `${issuer()}/oauth/revoke`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
  scopes_supported: ['blog:admin']
});
const prMeta = () => ({
  resource: resourceUrl(),
  authorization_servers: [issuer()],
  scopes_supported: ['blog:admin'],
  bearer_methods_supported: ['header'],
  resource_name: 'Juntial Blog Admin'
});

router.get(['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp', '/.well-known/openid-configuration'], (_req, res) => res.json(asMeta()));
router.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (_req, res) => res.json(prMeta()));

/* ----- Registro dinámico de clientes (RFC 7591) ----- */
router.post('/oauth/register', json, asyncH(async (req, res) => {
  const b = req.body || {};
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.filter((u) => /^https?:\/\//.test(u)) : [];
  if (!uris.length) return res.status(400).json({ error: 'invalid_redirect_uri' });
  const confidential = b.token_endpoint_auth_method && b.token_endpoint_auth_method !== 'none';
  const client = await OAuthClient.create({
    clientId: randomToken(16), clientSecret: confidential ? randomToken(32) : undefined,
    clientName: String(b.client_name || 'MCP client').slice(0, 100), redirectUris: uris
  });
  res.status(201).json({
    client_id: client.clientId, ...(client.clientSecret && { client_secret: client.clientSecret }),
    client_id_issued_at: Math.floor(Date.now() / 1000), client_name: client.clientName,
    redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
    token_endpoint_auth_method: confidential ? (b.token_endpoint_auth_method) : 'none'
  });
}));

/* ----- Pantalla de autorización: pide la clave del .env ----- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(params, clientName, error) {
  const hidden = Object.entries(params).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Conectar con Juntial Blog</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#F7F7F4;font-family:system-ui,sans-serif;color:#111}
.c{background:#fff;border:1px solid #E4E4DF;border-radius:16px;padding:32px;width:min(380px,90vw)}h1{font-size:22px;margin:0 0 8px}p{color:#55554F;font-size:14px;line-height:1.5}
label{display:block;font-size:14px;font-weight:600;margin:16px 0 6px}input[type=password]{width:100%;box-sizing:border-box;height:44px;border:1px solid #D6D6D0;border-radius:10px;padding:0 12px;font:inherit}
button{margin-top:16px;width:100%;height:44px;border:0;border-radius:10px;background:#4338CA;color:#fff;font:inherit;font-weight:600;cursor:pointer}.e{color:#B91C1C;font-size:14px}</style></head>
<body><form class="c" method="post" action="/oauth/authorize"><h1>juntial.blog · Admin</h1>
<p><b>${esc(clientName)}</b> quiere acceso completo de administrador al blog (artículos, autores, comentarios, usuarios…).</p>
${error ? `<p class="e">${esc(error)}</p>` : ''}${hidden}
<label for="k">Clave de acceso MCP</label><input id="k" type="password" name="access_key" autocomplete="current-password" autofocus required>
<button type="submit">Autorizar y conectar</button></form></body></html>`;
}

async function validateAuthRequest(p) {
  if (p.response_type !== 'code') return 'response_type debe ser code';
  if (!p.code_challenge || (p.code_challenge_method || 'S256') !== 'S256') return 'Se requiere PKCE S256';
  const client = await OAuthClient.findOne({ clientId: p.client_id }).lean();
  if (!client) return 'Cliente desconocido';
  if (!client.redirectUris.includes(p.redirect_uri)) return 'redirect_uri no registrada';
  return { client };
}

const pick = (src) => Object.fromEntries(['response_type', 'client_id', 'redirect_uri', 'state', 'scope', 'code_challenge', 'code_challenge_method', 'resource']
  .filter((k) => src[k] !== undefined).map((k) => [k, String(src[k])]));

router.get('/oauth/authorize', asyncH(async (req, res) => {
  const p = pick(req.query);
  const v = await validateAuthRequest(p);
  if (typeof v === 'string') return res.status(400).send(esc(v));
  res.set('Cache-Control', 'no-store').type('html').send(page(p, v.client.clientName));
}));

router.post('/oauth/authorize', rateLimit({ windowMs: 15 * 60e3, limit: 10 }), form, asyncH(async (req, res) => {
  const p = pick(req.body);
  const v = await validateAuthRequest(p);
  if (typeof v === 'string') return res.status(400).send(esc(v));
  if (!req.body.access_key || !safeEqual(req.body.access_key, config.mcpAccessKey)) {
    return res.status(401).type('html').send(page(p, v.client.clientName, 'Clave incorrecta'));
  }
  const code = randomToken(32);
  await OAuthCode.create({
    codeHash: sha256(code), clientId: p.client_id, redirectUri: p.redirect_uri, codeChallenge: p.code_challenge,
    scope: p.scope || 'blog:admin', resource: p.resource, expiresAt: new Date(Date.now() + 5 * 60e3)
  });
  const url = new URL(p.redirect_uri);
  url.searchParams.set('code', code);
  if (p.state) url.searchParams.set('state', p.state);
  res.redirect(302, url.toString());
}));

/* ----- Token ----- */
async function issueTokens(clientId, scope) {
  const access = randomToken(32), refresh = randomToken(32);
  const ttl = config.mcpTokenTtlDays * 864e5;
  await OAuthToken.insertMany([
    { tokenHash: sha256(access), type: 'access', clientId, scope, expiresAt: new Date(Date.now() + ttl) },
    { tokenHash: sha256(refresh), type: 'refresh', clientId, scope, expiresAt: new Date(Date.now() + ttl * 3) }
  ]);
  return { access_token: access, token_type: 'Bearer', expires_in: Math.floor(ttl / 1000), refresh_token: refresh, scope };
}

function clientCreds(req) {
  const h = req.get('authorization') || '';
  if (h.startsWith('Basic ')) {
    const [id, secret] = Buffer.from(h.slice(6), 'base64').toString().split(':').map(decodeURIComponent);
    return { id, secret };
  }
  return { id: req.body.client_id, secret: req.body.client_secret };
}

router.post('/oauth/token', rateLimit({ windowMs: 60e3, limit: 30 }), form, json, asyncH(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const err = (e, d, s = 400) => res.status(s).json({ error: e, error_description: d });
  const { id, secret } = clientCreds(req);
  const client = await OAuthClient.findOne({ clientId: id }).lean();
  if (!client) return err('invalid_client', 'Cliente desconocido', 401);
  if (client.clientSecret && !(secret && safeEqual(secret, client.clientSecret))) return err('invalid_client', 'Secreto inválido', 401);

  const b = req.body;
  if (b.grant_type === 'authorization_code') {
    const rec = await OAuthCode.findOneAndDelete({ codeHash: sha256(String(b.code || '')) }).lean();
    if (!rec || rec.expiresAt < new Date() || rec.clientId !== id) return err('invalid_grant', 'Código inválido o caducado');
    if (b.redirect_uri && b.redirect_uri !== rec.redirectUri) return err('invalid_grant', 'redirect_uri no coincide');
    const challenge = crypto.createHash('sha256').update(String(b.code_verifier || '')).digest('base64url');
    if (challenge !== rec.codeChallenge) return err('invalid_grant', 'PKCE inválido');
    return res.json(await issueTokens(id, rec.scope));
  }
  if (b.grant_type === 'refresh_token') {
    const rec = await OAuthToken.findOneAndDelete({ tokenHash: sha256(String(b.refresh_token || '')), type: 'refresh' }).lean();
    if (!rec || rec.expiresAt < new Date() || rec.clientId !== id) return err('invalid_grant', 'Refresh token inválido');
    return res.json(await issueTokens(id, rec.scope));
  }
  return err('unsupported_grant_type', 'grant_type no soportado');
}));

router.post('/oauth/revoke', form, json, asyncH(async (req, res) => {
  if (req.body.token) await OAuthToken.deleteOne({ tokenHash: sha256(String(req.body.token)) });
  res.json({ ok: true });
}));

/* ----- Protección del endpoint /mcp ----- */
export async function requireMcpAuth(req, res, next) {
  const h = req.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  const deny = () => res.status(401)
    .set('WWW-Authenticate', `Bearer realm="juntial-blog", resource_metadata="${config.baseUrl}/.well-known/oauth-protected-resource"`)
    .json({ error: 'unauthorized', error_description: 'Autorízate vía OAuth' });
  if (!token) return deny();
  try {
    const rec = await OAuthToken.findOne({ tokenHash: sha256(token), type: 'access' }).lean();
    if (!rec || rec.expiresAt < new Date()) return deny();
    req.mcpClient = rec.clientId;
    next();
  } catch (e) { next(e); }
}
