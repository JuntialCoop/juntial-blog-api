import crypto from 'node:crypto';
import slugifyLib from 'slugify';
import mongoose from 'mongoose';

export const slugify = (s) => slugifyLib(String(s || ''), { lower: true, strict: true, locale: 'es' });

export async function uniqueSlug(Model, base, excludeId) {
  const root = slugify(base) || 'item';
  let slug = root;
  for (let i = 2; ; i++) {
    const q = { slug };
    if (excludeId) q._id = { $ne: excludeId };
    if (!(await Model.exists(q))) return slug;
    slug = `${root}-${i}`;
  }
}

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export const isId = (v) => mongoose.isValidObjectId(v);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Minutos de lectura a partir de bloques/HTML (≈200 palabras/min)
export function readingMinutes(article) {
  let text = article.contentHtml || '';
  for (const b of article.blocks || []) {
    const d = b.data || {};
    text += ' ' + [d.html, d.text, d.code, (d.items || []).join(' ')].filter(Boolean).join(' ');
  }
  const words = text.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}

// Normaliza la URL de vídeo a {provider, id, embedUrl}
export function parseVideo(url) {
  try {
    const u = new URL(url);
    if (/youtube\.com|youtu\.be/.test(u.hostname)) {
      const id = u.hostname.includes('youtu.be') ? u.pathname.slice(1) : (u.searchParams.get('v') || u.pathname.split('/').pop());
      return { provider: 'youtube', id, embedUrl: `https://www.youtube-nocookie.com/embed/${id}` };
    }
    if (/vimeo\.com/.test(u.hostname)) {
      const id = u.pathname.split('/').filter(Boolean).pop();
      return { provider: 'vimeo', id, embedUrl: `https://player.vimeo.com/video/${id}` };
    }
    return { provider: 'file', embedUrl: url };
  } catch { return null; }
}
